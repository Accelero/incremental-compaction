import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import fixture, { model, report } from "./fixtures/provider.ts";
import telemetryCore from "../../telemetry-core/index.ts";
import { readEvents } from "../../telemetry-core/tests/read-events.ts";
import piTelemetry from "../index.ts";
import { TELEMETRY_CHANNEL, type TelemetryEvent } from "@incremental-compaction/telemetry-core/protocol";

async function run(enabled: boolean, coreMode: "enabled" | "disabled" | "absent") {
  const dir = await mkdtemp(join(tmpdir(), "pi-telemetry-smoke-"));
  const events: TelemetryEvent[] = [];
  const raw: string[] = [];
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const observe: ExtensionFactory = pi => {
    pi.events.on(TELEMETRY_CHANNEL, value => { events.push(value as TelemetryEvent); });
  };
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  try {
    const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [...(coreMode === "absent" ? [] : [telemetryCore]), fixture, observe, piTelemetry],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    loaded.runtime.flagValues.set("telemetry-dir", join(dir, "telemetry"));
    loaded.runtime.flagValues.set("telemetry-run-id", "fixture-run");
    loaded.runtime.flagValues.set("telemetry-disabled", coreMode === "disabled");
    loaded.runtime.flagValues.set("pi-telemetry", enabled);
    const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models"), refreshOnCreate: false });
    const result = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, model,
      resourceLoader: loader, settingsManager: settings, sessionManager: SessionManager.inMemory(dir), noTools: "all" });
    session = result.session;
    expect(result.extensionsResult.errors).toEqual([]);
    await session.bindExtensions({ mode: "json" });
    session.subscribe(event => { raw.push(event.type); });
    await session.prompt("fixture prompt", { expandPromptTemplates: false });
    const messages = structuredClone(session.messages);
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    const files = (await readdir(dir, { recursive: true })).filter(path => path.endsWith(".jsonl") && path.startsWith("telemetry/"));
    const canonical = files.flatMap(path => readEvents(join(dir, path)));
    return { events, raw, messages, canonical, files };
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
}

test("real Pi and core JSONL: exact usage, lifecycle capture, unchanged disabled/absent behavior", async () => {
  const enabled = await run(true, "enabled");
  const disabled = await run(false, "enabled");
  const coreDisabled = await run(true, "disabled");
  const absent = await run(true, "absent");
  expect(disabled.events).toEqual([]);
  for (const result of [disabled, coreDisabled, absent]) {
    expect(result.files).toEqual([]); expect(result.canonical).toEqual([]);
    expect(result.raw).toEqual(enabled.raw);
  }
  expect(enabled.files).toHaveLength(1);
  expect(enabled.canonical).toHaveLength(enabled.events.length);
  expect(enabled.canonical[0].event_type).toBe("session.started");
  expect(enabled.canonical.at(-1)?.event_type).toBe("session.ended");
  for (const [index, row] of enabled.canonical.entries()) {
    expect(row.sequence).toBe(index + 1); expect(row.run_id).toBe("fixture-run");
    expect(row.correlation).toEqual(enabled.events[index].correlation);
    expect(row.payload).toEqual(enabled.events[index].payload);
  }
  expect(enabled.raw).toEqual(disabled.raw); expect(enabled.raw).toEqual(absent.raw);
  const assistants = (result: typeof enabled) => result.messages.filter(message => message.role === "assistant");
  expect(assistants(enabled)).toEqual(assistants(coreDisabled)); expect(assistants(enabled)).toEqual(assistants(disabled)); expect(assistants(enabled)).toEqual(assistants(absent));
  const calls = enabled.canonical.filter(event => event.event_type === "model_call.completed");
  expect(calls).toHaveLength(1); expect(calls[0].payload?.pi_usage).toEqual(report);
  expect(calls[0].payload).toMatchObject({ usage_status: "complete", usage_mapping_version: "pi-usage/v1", pi_version: "0.86.1",
    usage_normalized: { input_tokens: 11, output_tokens: 7, reasoning_tokens: 2, cache_read_tokens: 13, cache_write_tokens: 3,
      total_tokens: 34, prompt_tokens_total: 27, cache_miss_tokens: 14 } });
  expect(enabled.events.filter(event => event.event_type === "model_call.first_token")).toHaveLength(1);
  expect(enabled.events.filter(event => event.event_type === "turn.started")).toHaveLength(1);
  expect(JSON.stringify(enabled.events)).not.toContain("fixture prompt");
  expect(JSON.stringify(enabled.events)).not.toContain("fixture response");
}, 30000);
