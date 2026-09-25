import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import incrementalCompaction from "../index.ts";
import telemetryCore from "../../telemetry-core/index.ts";
import piTelemetry from "../../pi-telemetry/index.ts";
import { readEvents } from "../../telemetry-core/tests/read-events.ts";
import { fixtureCompression } from "./structured-fixture.ts";
import { COMPACTION_SYSTEM_RULES } from "../src/prompt.ts";

type Request = { model: string; messages: { role: string; content?: unknown; tool_calls?: unknown; reasoning_details?: { type: string; text: string }[] }[] };
async function run(enabled: boolean, recordContents = false, exportContents = false) {
  const names = ["PI_TELEMETRY_RECORD_CONTENTS", "PI_TELEMETRY_EXPORT_CONTENTS", "PI_TEST_SECRET"] as const;
  const oldEnv = names.map(name => process.env[name]);
  process.env.PI_TELEMETRY_RECORD_CONTENTS = recordContents ? "1" : "0";
  process.env.PI_TELEMETRY_EXPORT_CONTENTS = exportContents ? "1" : "0";
  process.env.PI_TEST_SECRET = "fixture-sensitive-value";
  const dir = await mkdtemp("/tmp/pi-request-loop-");
  const requests: Request[] = [];
  let mainCalls = 0;
  const server = Bun.serve({ port: 0, fetch: async request => {
    const body = await request.json() as Request;
    requests.push(body);
    const auxiliary = body.model === "small";
    if (!auxiliary) mainCalls++;
    const useTool = !auxiliary && mainCalls < 3;
    const delta = useTool
      ? { role: "assistant", content: "I will read the note.", reasoning: "Prior hypothesis; inspect file, not yet verified.", reasoning_details: [{ type: "reasoning.text", text: "Prior hypothesis; inspect file, not yet verified.", format: "unknown", index: 0 }], tool_calls: [{ index: 0, id: `read-${mainCalls}`, type: "function", function: { name: "read", arguments: JSON.stringify({ path: "note.txt" }) } }] }
      : { role: "assistant", content: auxiliary ? fixtureCompression(String(body.messages.at(-1)?.content), "Recorded file inspection and read result.") : "Done" };
    const chunk = (delta: unknown, finish: string | null, usage?: unknown) => ({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) });
    const chunks = [chunk(delta, null), chunk({}, useTool ? "tool_calls" : "stop", { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } })];
    return new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  } });
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  try {
    await writeFile(join(dir, "note.txt"), "COMPLETE_TOOL_OUTPUT fixture-sensitive-value " + "notes ".repeat(100));
    const path = join(dir, "compaction.json");
    await writeFile(path, JSON.stringify({ enabled, thresholdTokens: 0, historyContextTokens: 2000, telemetry: true, failurePolicy: "error",
      pipeline: [{ type: "llm", provider: "request-fixture", model: "small", systemPrompt: "Preserve the work in progress.", reasoning: "off", maxOutputTokens: 128, timeoutMs: 5000 }] }));
    const model: Model<"openai-completions"> = { id: "main", name: "main", provider: "request-fixture", api: "openai-completions", baseUrl: `http://127.0.0.1:${server.port}/v1`, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 128 };
    const provider: ExtensionFactory = pi => { pi.registerProvider(model.provider, { baseUrl: model.baseUrl, api: model.api, apiKey: "fixture-only", models: [model, { ...model, id: "small", name: "small" }] }); };
    const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [telemetryCore, provider, piTelemetry, incrementalCompaction] });
    await loader.reload();
    const loaded = loader.getExtensions();
    expect(loaded.errors).toEqual([]);
    loaded.runtime.flagValues.set("telemetry-dir", join(dir, "telemetry"));
    loaded.runtime.flagValues.set("incremental-compaction-config", path);
    const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models"), refreshOnCreate: false });
    const result = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, model, resourceLoader: loader, settingsManager: settings, sessionManager: SessionManager.inMemory(dir), tools: ["read"] });
    session = result.session;
    await session.bindExtensions({ mode: "json" });
    await session.prompt("Read note.txt twice and finish.", { expandPromptTemplates: false });
    expect(session.messages.filter(m => m.role === "toolResult")).toHaveLength(2);
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    const files = (await readdir(join(dir, "telemetry"), { recursive: true })).filter(f => f.endsWith(".jsonl"));
    const events = files.flatMap(f => readEvents(join(dir, "telemetry", f)));
    const content = events.filter(e => e.content_record);
    if (recordContents) {
      expect(content.filter(e => e.event_type === "model_call.request_content")).toHaveLength(3);
      expect(content.filter(e => e.event_type === "incremental.aux_call.request_content")).toHaveLength(3);
      expect(content.filter(e => e.event_type.endsWith(".response_content"))).toHaveLength(6);
      expect(content.filter(e => e.event_type === "tool_call.result_content")).toHaveLength(2);
      expect(JSON.stringify(content)).toContain("BEGIN_COMPRESSION_TARGET_");
      expect(JSON.stringify(content)).toContain("COMPLETE_TOOL_OUTPUT");
      expect(JSON.stringify(content)).not.toContain("fixture-sensitive-value");
      expect(content.every(e => e.local_only === !exportContents && e.correlation?.model_call_id)).toBe(true);
    } else expect(content).toEqual([]);
    return requests;
  } finally { session?.dispose(); for (const [i, name] of names.entries()) { if (oldEnv[i] === undefined) delete process.env[name]; else process.env[name] = oldEnv[i]; } await server.stop(true); await rm(dir, { recursive: true, force: true }); }
}

test("actual Pi single-turn tool loop sends capsules before every API request and preserves wire prefixes", async () => {
  const enabled = await run(true), disabled = await run(false);
  const main = enabled.filter(r => r.model === "main"), auxiliary = enabled.filter(r => r.model === "small");
  expect(main).toHaveLength(3); expect(auxiliary).toHaveLength(3);
  expect(enabled.map(r => r.model)).toEqual(["small", "main", "small", "main", "small", "main"]);
  expect(disabled.map(r => r.model)).toEqual(["main", "main", "main"]);
  for (const [index, request] of main.entries()) {
    expect(JSON.stringify(request)).not.toContain("Incremental context capsule");
    expect(JSON.stringify(request)).not.toContain("capsule_id");
    expect(request.messages.filter(m => m.role === "tool")).toHaveLength(index);
    expect(request.messages.filter(m => m.tool_calls !== undefined)).toHaveLength(index);
    if (index) {
      const assistant = request.messages.find(m => m.role === "assistant");
      expect(assistant?.reasoning_details?.[0].type).toBe("reasoning.text");
      expect(assistant?.reasoning_details?.[0].text).toContain("Recorded file inspection and read result.");
      expect(assistant?.reasoning_details?.[0].text).not.toContain("Prior hypothesis");
      expect(assistant?.content).toContain("Recorded file inspection and read result.");
    }
    if (index) expect(request.messages.slice(0, main[index - 1].messages.length)).toEqual(main[index - 1].messages);
  }
  expect(JSON.stringify(disabled[1])).toContain("COMPLETE_TOOL_OUTPUT");
  for (const request of auxiliary) {
    expect(JSON.stringify(request.messages[0])).toContain(COMPACTION_SYSTEM_RULES.split("\n")[0]);
    expect(JSON.stringify(request)).toContain("BEGIN_COMPRESSION_TARGET_");
    expect(JSON.stringify(request)).toContain("BEGIN_REFERENCE_CONTEXT_");
  }
  expect(JSON.stringify(auxiliary[1])).toContain("COMPLETE_TOOL_OUTPUT");
  expect(JSON.stringify(auxiliary[1])).toContain("capsule_id");
}, 30000);

test("opt-in JSONL captures main and compression wire payloads, replies and tool results with secrets removed", async () => {
  await run(true, true);
}, 30000);

test("content export is separately opt-in for both main and auxiliary producers", async () => {
  await run(true, true, true);
}, 30000);
