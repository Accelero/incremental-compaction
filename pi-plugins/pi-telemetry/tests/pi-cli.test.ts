import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readEvents } from "../../telemetry-core/tests/read-events.ts";
import { report } from "./fixtures/provider.ts";

const pi = Bun.which("pi");
test.skipIf(!pi)("installed Pi CLI loads core and adapter and records mapped usage without network access", async () => {
  if (!pi) throw new Error("Pi unavailable");
  const cwd = await mkdtemp(join(tmpdir(), "pi-telemetry-cli-"));
  try {
    const child = Bun.spawn([pi, "--offline", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-tools",
      "-e", resolve(import.meta.dir, "../../telemetry-core/index.ts"),
      "-e", resolve(import.meta.dir, "../index.ts"),
      "-e", resolve(import.meta.dir, "fixtures/provider.ts"),
      "--provider", "telemetry-fixture", "--model", "fixture", "--mode", "json", "-p", "fixture prompt"], {
      cwd, env: { ...process.env, PI_CODING_AGENT_DIR: join(cwd, "agent"), PI_TELEMETRY_DIR: join(cwd, "telemetry"),
        PI_TELEMETRY_RUN_ID: "cli-run", PI_TELEMETRY_DISABLED: "0" },
      // Pi reads non-TTY stdin before starting; isolate it from the test runner.
      stdin: "ignore", stdout: Bun.file(join(cwd, "stdout.jsonl")), stderr: Bun.file(join(cwd, "stderr.log")),
    });
    const timeout = setTimeout(() => { child.kill(); }, 15000);
    try {
      const exitCode = await child.exited;
      const [stdout, stderr] = await Promise.all([
        Bun.file(join(cwd, "stdout.jsonl")).text(), Bun.file(join(cwd, "stderr.log")).text(),
      ]);
      expect(stderr).toBe("");
      expect(exitCode).toBe(0);
      expect(stdout).toContain('"message_end"');
      const files = (await readdir(join(cwd, "telemetry"), { recursive: true })).filter(path => path.endsWith(".jsonl"));
      expect(files).toHaveLength(1);
      const rows = readEvents(join(cwd, "telemetry", files[0]));
      expect(rows[0].event_type).toBe("session.started");
      expect(rows.at(-1)?.event_type).toBe("session.ended");
      const calls = rows.filter(row => row.event_type === "model_call.completed");
      expect(calls).toHaveLength(1);
      expect(calls[0].payload?.pi_usage).toEqual(report);
      expect(calls[0].payload).toMatchObject({ usage_mapping_version: "pi-usage/v1", usage_status: "complete",
        usage_normalized: { total_tokens: 34, reasoning_tokens: 2, prompt_tokens_total: 27, cache_miss_tokens: 14 } });
      expect(JSON.stringify(rows)).not.toContain("fixture prompt");
    } finally { clearTimeout(timeout); }
  } finally { await rm(cwd, { recursive: true, force: true }); }
}, 20000);
