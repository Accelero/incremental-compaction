import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readEvents } from "../../telemetry-core/tests/read-events.ts";
const pi = Bun.which("pi");
test.skipIf(!pi)("installed Pi selects default or CLI tools and records independent edit operations through core", async () => {
  if (!pi) throw new Error("Missing pi");
  const dir = await mkdtemp("/tmp/shell-file-tools-pi-");
  try {
    for (const mode of ["omitted", "disabled", "enabled", "enabled-recorded"]) {
      const config = join(dir, `${mode}.json`); await writeFile(config, JSON.stringify({ enabled: mode.startsWith("enabled"), implementation: "stub" }));
      const cwd = join(dir, mode); await Bun.$`mkdir -p ${cwd}`.quiet();
      await writeFile(join(cwd, "README.txt"), "unchanged fixture\n");
      const child = Bun.spawn([pi, "--offline", "--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-themes",
        "--tools", "read,bash,edit,write", "-e", resolve(import.meta.dir, "../../telemetry-core/index.ts"), "-e", resolve(import.meta.dir, "../../pi-telemetry/index.ts"),
        "-e", resolve(import.meta.dir, "../index.ts"), "-e", resolve(import.meta.dir, "../../../runner/fixtures/provider.ts"),
        ...mode === "omitted" ? [] : ["--shell-file-tools-config", config],
        "--provider", "experiment-fixture", "--model", "fixture", "--mode", "json", "--session-dir", join(cwd, "sessions"), "-p", "[fixture:file-tools]"],
      { cwd, env: { ...process.env, PI_CODING_AGENT_DIR: join(cwd, "agent"), PI_TELEMETRY_DIR: join(cwd, "telemetry"), PI_TELEMETRY_DISABLED: "0",
        PI_TELEMETRY_RUN_ID: "file-tools-test", PI_TELEMETRY_RECORD_CONTENTS: mode === "enabled-recorded" ? "1" : "0", PI_TELEMETRY_EXPORT_CONTENTS: "0" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => child.kill(), 15000);
      try {
        const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        expect(err).toBe(""); expect(exit).toBe(0); expect(out).toContain('"message_end"');
        const files = (await readdir(join(cwd, "telemetry"), { recursive: true })).filter(f => f.endsWith(".jsonl"));
        const events = files.flatMap(f => readEvents(join(cwd, "telemetry", f)));
        const tools = events.filter(e => e.event_type === "tool_call.completed");
        if (mode.startsWith("enabled")) {
          expect(tools).toHaveLength(4);
          expect(tools.filter(e => e.payload?.tool_name === "bash")).toHaveLength(1);
          expect(tools.filter(e => e.payload?.tool_name === "edit")).toHaveLength(2);
          expect(events.some(e => e.event_type === "shell_file_tools.feedback_diagnostic")).toBe(false);
          const cli = tools.filter(e => e.source === "shell-file-tools");
          expect(cli.every(e => e.correlation?.parent_tool_call_id === "fixture-file-tools")).toBe(true);
          expect(cli.every(e => typeof e.correlation?.model_call_id === "string")).toBe(true);
          const contents = events.filter(e => e.source === "shell-file-tools" && e.content_record);
          expect(contents.length).toBe(mode === "enabled-recorded" ? 2 : 0);
          expect(contents.every(e => e.local_only === true)).toBe(true);
          const sessions = (await readdir(join(cwd, "sessions"))).filter(f => f.endsWith(".jsonl"));
          const session = await readFile(join(cwd, "sessions", sessions[0]), "utf8");
          expect(session).toContain('"customType":"shell-file-tools.feedback"');
          expect(session).not.toContain("old synthetic value");
          const entries = session.trim().split("\n").map(line => JSON.parse(line) as { message?: { role?: string; isError?: boolean; details?: { fileTools?: { operations?: unknown[] } } } });
          const failedShell = entries.find(entry => entry.message?.role === "toolResult" && entry.message.isError)?.message;
          expect(failedShell?.details?.fileTools?.operations).toHaveLength(3);
        } else {
          expect(tools).toHaveLength(1); expect(tools[0].payload).toMatchObject({ tool_name: "edit", invocation_surface: "native", is_error: true });
          expect(events.some(e => e.source === "shell-file-tools")).toBe(false);
        }
        expect(await readFile(join(cwd, "README.txt"), "utf8")).toBe("unchanged fixture\n");
      } finally { clearTimeout(timer); }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 50000);

test.skipIf(!pi)('installed Pi receives stdout images in the correlated bash result on the next model request', async () => {
  if (!pi) throw new Error('Missing pi');
  const dir = await mkdtemp('/tmp/pi-stdout-image-');
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
    await writeFile(join(dir, 'image.png'), png);
    const config = join(dir, 'config.json'); await writeFile(config, JSON.stringify({ enabled: true }));
    const child = Bun.spawn([pi, '--offline', '--no-extensions', '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-themes',
      '-e', resolve(import.meta.dir, '../index.ts'), '-e', resolve(import.meta.dir, '../../../runner/fixtures/provider.ts'),
      '--shell-file-tools-config', config, '--provider', 'experiment-fixture', '--model', 'fixture', '--mode', 'json',
      '--session-dir', join(dir, 'sessions'), '-p', '[fixture:stdout-image] Inspect image stdout.'],
    { cwd: dir, env: { ...process.env, PI_CODING_AGENT_DIR: join(dir, 'agent') }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    const timer = setTimeout(() => child.kill(), 15000);
    try {
      const [code, out, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(code).toBe(0); expect(error).toBe(''); expect(out).toContain('stdout image received');
      const files = await readdir(join(dir, 'sessions'));
      const session = await readFile(join(dir, 'sessions', files.find(f => f.endsWith('.jsonl')) ?? ''), 'utf8');
      expect(session).toContain('"type":"image"'); expect(session).toContain('"toolCallId":"fixture-stdout-image"');
    } finally { clearTimeout(timer); }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20000);
