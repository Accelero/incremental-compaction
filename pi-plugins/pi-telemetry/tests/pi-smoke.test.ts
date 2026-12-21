import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import fixture, { model, report } from "./fixtures/provider.ts";
import telemetryCore from "../../telemetry-core/index.ts";
import { readEvents } from "../../telemetry-core/tests/read-events.ts";
import incrementalCompaction from "../../incremental-compaction/index.ts";
import piTelemetry from "../index.ts";
import { TELEMETRY_CHANNEL, type TelemetryEvent } from "@incremental-compaction/telemetry-core/protocol";

async function run(enabled: boolean, coreMode: "enabled" | "disabled" | "absent", incremental = false, endpoint?: string) {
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
      extensionFactories: [...(coreMode === "absent" ? [] : [telemetryCore]), fixture, observe, piTelemetry, ...(incremental ? [incrementalCompaction] : [])],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    loaded.runtime.flagValues.set("telemetry-dir", join(dir, "telemetry"));
    loaded.runtime.flagValues.set("telemetry-run-id", "fixture-run");
    loaded.runtime.flagValues.set("telemetry-disabled", coreMode === "disabled");
    loaded.runtime.flagValues.set("pi-telemetry", enabled);
    if (endpoint) loaded.runtime.flagValues.set("telemetry-otel-endpoint", endpoint);
    if (incremental) {
      const configPath = join(dir, "compaction.json");
      await writeFile(configPath, JSON.stringify({ enabled: true, telemetry: true, thresholdTokens: 80, failurePolicy: "retain",
        pipeline: [{ type: "terminal", enabled: true }, { type: "json", enabled: true }, { type: "llm", provider: model.provider, model: model.id, systemPrompt: "summary", reasoning: "off", maxOutputTokens: 50, timeoutMs: 1000 }] }));
      loaded.runtime.flagValues.set("incremental-compaction-config", configPath);
    }
    const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models"), refreshOnCreate: false });
    const result = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, model,
      resourceLoader: loader, settingsManager: settings, sessionManager: SessionManager.inMemory(dir), noTools: "all" });
    session = result.session;
    expect(result.extensionsResult.errors).toEqual([]);
    await session.bindExtensions({ mode: "json" });
    session.subscribe(event => { raw.push(event.type); });
    await session.prompt("fixture prompt", { expandPromptTemplates: false });
    if (incremental) for (let i = 0; i < 3; i++) await session.prompt("synthetic padding ".repeat(100), { expandPromptTemplates: false });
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
  expect(calls[0].payload?.cost_estimate).toMatchObject({ source: "pi_model_pricing", currency: "USD", estimated: true, details: { total: 0 } });
  expect(calls[0].payload).toMatchObject({ usage_status: "complete", usage_mapping_version: "pi-usage/v2", pi_version: "1.10.0",
    usage_normalized: { input_tokens: 11, output_tokens: 7, reasoning_tokens: 2, cache_read_tokens: 13, cache_write_tokens: 3,
      total_tokens: 34, prompt_tokens_total: 27, cache_miss_tokens: 14 } });
  expect(enabled.events.filter(event => event.event_type === "model_call.first_token")).toHaveLength(1);
  expect(enabled.events.filter(event => event.event_type === "turn.started")).toHaveLength(1);
  expect(JSON.stringify(enabled.events)).not.toContain("fixture prompt");
  expect(JSON.stringify(enabled.events)).not.toContain("fixture response");
}, 30000);


test("all three plugins: multiple capsules, exact auxiliary usage, and core-disabled parity", async () => {
  const enabled = await run(true, "enabled", true);
  const disabled = await run(true, "disabled", true);
  const absent = await run(true, "absent", true);
  expect(enabled.raw).toEqual(disabled.raw);
  expect(enabled.raw).toEqual(absent.raw);
  const contents = (messages: typeof enabled.messages) => messages.map(m => ({ role: m.role, content: "content" in m ? m.content : null }));
  expect(contents(enabled.messages)).toEqual(contents(disabled.messages));
  expect(contents(enabled.messages)).toEqual(contents(absent.messages));
  expect(disabled.canonical).toEqual([]);
  expect(absent.canonical).toEqual([]);
  const capsules = enabled.canonical.filter(e => e.event_type === "incremental.capsule.created");
  expect(capsules).toHaveLength(3);
  expect(new Set(capsules.map(e => e.correlation?.capsule_id)).size).toBe(3);
  const auxiliary = enabled.canonical.filter(e => e.event_type === "incremental.aux_call.completed");
  expect(auxiliary).toHaveLength(3);
  const stages = enabled.canonical.filter(e => e.event_type === "incremental.stage.completed");
  expect(stages).toHaveLength(9);
  expect(stages.slice(0, 3).map(e => e.payload?.stage_type)).toEqual(["terminal", "json", "llm"]);
  for (const aux of auxiliary) {
    const position = enabled.canonical.indexOf(aux);
    const nextStart = enabled.canonical.slice(position + 1).find(e => e.event_type === "model_call.started");
    const nextEnd = enabled.canonical.slice(position + 1).find(e => e.event_type === "model_call.completed");
    expect(nextStart).toBeDefined();
    expect(nextStart?.payload?.start_hook).toBe("before_provider_request");
    expect(nextStart?.correlation?.model_call_id).toBe(nextEnd?.correlation?.model_call_id);
  }

  for (const event of auxiliary) expect(event.payload).toMatchObject({ role: "aux_incremental", usage_reported: report, cost_estimate: { source: "pi_model_pricing", currency: "USD", estimated: true, details: { total: 0 } },
    usage_status: "complete", usage_mapping_version: "pi-usage/v2", usage_normalized: { reasoning_tokens: 2, total_tokens: 34 } });
  expect(enabled.canonical.filter(e => e.event_type === "model_call.completed")).toHaveLength(4);
}, 30000);


test("all three plugins flush every OTLP event including the final shutdown producer", async () => {
  const exported: unknown[] = [];
  const server = Bun.serve({ port: 0, fetch: async request => {
    const body = await request.json() as { resourceSpans: { scopeSpans: { spans: { attributes: { key: string; value: { stringValue: string } }[] }[] }[] }[] };
    for (const resource of body.resourceSpans) for (const scope of resource.scopeSpans) for (const span of scope.spans) {
      const canonical = span.attributes.find(a => a.key === "telemetry.canonical_json");
      if (!canonical) throw new Error("Missing canonical event");
      exported.push(JSON.parse(canonical.value.stringValue) as unknown);
    }
    return Response.json({});
  } });
  try {
    const result = await run(true, "enabled", true, `http://127.0.0.1:${server.port}/v1/traces`);
    expect(exported).toEqual(result.canonical);
    expect(result.canonical.at(-1)?.event_type).toBe("session.ended");
  } finally { await server.stop(true); }
}, 30000);
