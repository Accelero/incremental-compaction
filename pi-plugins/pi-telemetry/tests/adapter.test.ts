import { expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import extension from "../index.ts";
import { registerTelemetry } from "../src/adapter.ts";
import { jsonBytes, usagePayload } from "../src/measurements.ts";
import { TELEMETRY_CHANNEL, TELEMETRY_FLUSH_CHANNEL, type TelemetryEvent } from "@incremental-compaction/telemetry-core/protocol";
import { validateEvent } from "../../telemetry-core/src/validation.ts";
import { TelemetryCore } from "../../telemetry-core/src/core.ts";
import { MemorySink } from "../../telemetry-core/src/sinks.ts";

const usage = { input: 100, output: 20, cacheRead: 80, cacheWrite: 10, cacheWrite1h: 4, reasoning: 6, totalTokens: 210,
  cost: { input: 0.1, output: 0.2, cacheRead: 0.03, cacheWrite: 0.04, total: 0.37 } };
const assistant = (stopReason = "stop", report: unknown = usage) => ({ role: "assistant", provider: "fixture", model: "fake", content: [{ type: "text", text: "PRIVATE" }], stopReason, usage: report });
function harness(enabled = true, broken = false, recordContents = false) {
  const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
  const events: TelemetryEvent[] = [];
  const sink = new MemorySink();
  const core = new TelemetryCore({ sessionId: "session-1", runId: "unit", recordingId: "unit", sink });
  let time = 0, seq = 0;
  const pi = { on: (name: string, fn: (event: unknown, ctx: ExtensionContext) => unknown) => handlers.set(name, fn),
    events: { emit: (channel: string, event: TelemetryEvent) => {
      if (channel === TELEMETRY_FLUSH_CHANNEL) return;
      expect(channel).toBe(TELEMETRY_CHANNEL); if (broken) throw new Error("unavailable"); validateEvent(event); events.push(event); core.record(event);
    } } };
  registerTelemetry(pi as unknown as ExtensionAPI, { enabled, recordContents, now: () => time, id: () => `id-${++seq}` });
  const ctx = { sessionManager: { getSessionId: () => "session-1" }, getContextUsage: () => ({ tokens: 200, contextWindow: 1000, percent: 20 }) } as unknown as ExtensionContext;
  const fire = (name: string, event: object = {}) => {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`Missing hook: ${name}`);
    expect(handler({ type: name, ...event }, ctx)).toBeUndefined();
    expect(core.health.rejected).toBe(0);
    expect(core.health.accepted).toBe(events.length);
  };
  const shutdown = async (event: object) => {
    const handler = handlers.get("session_shutdown");
    if (!handler) throw new Error("Missing shutdown handler");
    expect(await handler(event, ctx)).toBeUndefined();
  };
  return { shutdown, events, canonical: sink.events, fire, tick: (ms: number) => { time += ms; } };
}
function start(h: ReturnType<typeof harness>) { h.fire("session_start", { reason: "startup" }); h.fire("agent_start"); h.fire("turn_start", { turnIndex: 0 }); }

test("authoritative usage, sparse streaming, timing, context correlation and producer envelope", () => {
  const h = harness(); expect(h.events).toEqual([]); start(h);
  h.fire("context", { messages: [{ content: "PRIVATE" }] });
  h.fire("message_start", { message: assistant() });
  h.fire("before_provider_request", { payload: {} }); h.tick(12);
  for (const delta of ["", "PRIVATE", "more"]) h.fire("message_update", { message: assistant(), assistantMessageEvent: { type: "thinking_delta", delta } });
  h.tick(8); h.fire("message_end", { message: assistant() });
  const completed = h.events.filter(e => e.event_type === "model_call.completed");
  expect(completed).toHaveLength(1);
  expect(completed[0].payload).toMatchObject({ pi_usage: usage, provider_usage_raw: null, duration_ms: 20, time_to_first_token_ms: 12 });
  expect(h.events.filter(e => e.event_type === "model_call.first_token")).toHaveLength(1);
  expect(h.events.find(e => e.event_type === "context.sampled")?.correlation?.model_call_id).toBe(completed[0].correlation?.model_call_id);
  expect(JSON.stringify(h.events)).not.toContain("PRIVATE");
  for (const event of h.events) {
    expect(event.source).toBe("pi-telemetry"); expect(event.correlation?.operation_id).toBeString(); expect(event.session_id).toBe("session-1");
    expect(event).not.toHaveProperty("sequence"); expect(event).not.toHaveProperty("event_id");
  }
});

test("multi-tool turn retains failures and update counts without copying payloads", () => {
  const h = harness(); start(h); h.fire("message_end", { message: assistant("toolUse") });
  for (const toolCallId of ["a", "b"]) {
    const event = { toolCallId, toolName: "bash", args: { command: "PRIVATE" } };
    h.fire("tool_execution_start", event); h.tick(3);
    h.fire("tool_execution_update", { ...event, partialResult: "PRIVATE" });
    h.fire("tool_result", { ...event, content: [{ type: "text", text: "PRIVATE" }], isError: true });
    h.fire("tool_execution_end", { ...event, result: { details: { usage, secret: "PRIVATE" } }, isError: true });
  }
  h.fire("turn_end", { turnIndex: 0, toolResults: [{}, {}] });
  expect(h.events.filter(e => e.event_type === "turn.started")).toHaveLength(1);
  const results = h.events.filter(e => e.event_type === "tool_call.completed"); expect(results).toHaveLength(2);
  for (const result of results) expect(result.payload).toMatchObject({ is_error: true, duration_ms: 3, update_count: 1, nested_usage: null });
  expect(JSON.stringify(h.events)).not.toContain("PRIVATE");
});

test("failed attempts retain stop reasons, missing usage and unknown timing", () => {
  const h = harness(); start(h);
  for (const stop of ["error", "aborted", "stop"]) h.fire("message_end", { message: assistant(stop, stop === "stop" ? usage : null) });
  const calls = h.events.filter(e => e.event_type === "model_call.completed");
  expect(calls.map(e => e.payload?.status)).toEqual(["error", "aborted", "completed"]);
  expect(calls.map(e => e.payload?.call_index)).toEqual([1, 2, 3]);
  expect(calls[0].payload?.pi_usage).toBeNull(); expect(calls[0].payload?.duration_ms).toBeNull();
});

test("compaction terminal outcomes correlate and extension usage is not traditional", () => {
  const h = harness(); start(h);
  for (const fromExtension of [false, true]) {
    h.fire("session_before_compact", { preparation: { tokensBefore: 400 }, reason: "threshold", willRetry: false });
    h.fire("session_compact", { compactionEntry: { tokensBefore: 400, usage, summary: "PRIVATE" }, fromExtension, reason: "threshold", willRetry: false });
    const [a, b] = h.events.slice(-2); expect(a.correlation?.compaction_id).toBe(b.correlation?.compaction_id);
    expect(b.payload?.role).toBe(fromExtension ? null : "aux_traditional_compaction"); expect(b.payload?.pi_usage).toEqual(usagePayload(usage, "0.86.1", true).pi_usage);
  }
  h.fire("session_before_compact", { preparation: { tokensBefore: 400 }, reason: "overflow", willRetry: true });
  h.fire("session_compact_failed", { reason: "overflow", willRetry: true, aborted: true, fromExtension: false, errorMessage: "PRIVATE" });
  expect(h.events.at(-1)?.payload).toMatchObject({ aborted: true, pi_usage: null }); expect(JSON.stringify(h.events)).not.toContain("PRIVATE");
});

test("disabled and failing sinks do not mutate or return interception results", async () => {
  for (const h of [harness(false), harness(true, true)]) {
    start(h); const messages = Object.freeze([Object.freeze({ role: "user", content: "PRIVATE" })]);
    h.fire("context", { messages }); h.fire("message_end", { message: Object.freeze(assistant()) });
    h.fire("tool_result", { toolCallId: "a", toolName: "bash", content: messages, isError: false });
    h.fire("session_before_compact", { preparation: { tokensBefore: 4 }, reason: "manual" });
    await h.shutdown( { reason: "quit" }); expect(h.events).toEqual([]);
  }
});

test("session replacement clears stale correlations", async () => {
  const h = harness(); start(h); h.fire("tool_execution_start", { toolCallId: "a", toolName: "bash", args: {} });
  await h.shutdown( { reason: "new" }); h.fire("session_start", { reason: "new" });
  h.fire("tool_execution_end", { toolCallId: "a", toolName: "bash", result: {}, isError: false });
  expect(h.events.at(-1)?.correlation?.turn_id).toBeUndefined(); expect(h.events.at(-1)?.payload?.duration_ms).toBeNull();
});

test("usage keeps unknown fields null, zero explicit, and reasoning separate without summing", () => {
  expect(usagePayload(null, "0.86.1", false).pi_usage).toBeNull();
  const partial = usagePayload({ input: 0, output: 20, reasoning: 6 }, "0.86.1", true);
  expect(partial.pi_usage).toEqual({ input: 0, output: 20, reasoning: 6 });
  expect(partial.usage_normalized).toMatchObject({ input_tokens: 0, output_tokens: 20, reasoning_tokens: 6, cache_read_tokens: null, total_tokens: null });
  expect(usagePayload(usage, "0.86.1", true).pi_usage?.totalTokens).toBe(210); expect(jsonBytes("é")).toBe(4);
  const cycle: Record<string, unknown> = {}; cycle.self = cycle; expect(jsonBytes(cycle)).toBeNull();
});

test("factory registers an explicit disable flag without emitting", () => {
  const flags: unknown[] = [];
  extension({ registerFlag: (...args: unknown[]) => flags.push(args), getFlag: () => false, on: () => {},
    events: { emit: () => { throw new Error("factory emitted"); } } } as unknown as ExtensionAPI);
  expect(flags).toHaveLength(1);
});


test("core accepts model changes and complete agent lifecycle; missing usage survives recording", async () => {
  const h = harness(); start(h);
  h.fire("model_select", { model: { provider: "fixture", id: "next" }, source: "set" });
  h.fire("message_end", { message: assistant("error", { input: 0, output: 4 }) });
  h.fire("turn_end", { turnIndex: 0, toolResults: [] });
  h.fire("agent_end", { messages: [] }); h.fire("agent_settled");
  await h.shutdown( { reason: "quit" });
  expect(h.canonical.map(e => e.event_type)).toEqual(h.events.map(e => e.event_type));
  const call = h.canonical.find(e => e.event_type === "model_call.completed");
  expect(call?.payload?.pi_usage).toEqual({ input: 0, output: 4 });
  expect(call?.payload?.usage_normalized).toMatchObject({ cache_read_tokens: null, reasoning_tokens: null, total_tokens: null });
  const change = h.canonical.find(e => e.event_type === "model.changed");
  expect(change?.payload).toMatchObject({ model: "next", previous_model: null });
  expect(h.canonical.at(-1)?.correlation).toEqual({ operation_id: "session-1" });
});


test("invalid domain usage is retained by core without treating structural acceptance as completeness", () => {
  const h = harness(); start(h);
  const source = { ...usage, totalTokens: 999 };
  h.fire("message_end", { message: assistant("stop", source) });
  expect(h.canonical.at(-1)?.payload).toMatchObject({ pi_usage: source, usage_status: "invalid",
    usage_normalized: null, usage_validation_scope: "pi_usage_fields", usage_issues: ["invalid:total_mismatch"] });
});

test("provider failure telemetry retains HTTP status without private response text", () => {
  const h = harness(); start(h);
  h.fire("message_end", { message: { ...assistant("error"), errorMessage: '402: {"message":"Insufficient credits", "key":"PRIVATE"}' } });
  const completed = h.canonical.find(e => e.event_type === "model_call.completed");
  expect(completed?.payload?.provider_error).toMatchObject({ http_status: 402, category: "payment_required" });
  expect(JSON.stringify(h.canonical)).not.toContain("PRIVATE");
});

test("main request timing excludes context preparation with contents enabled or disabled", () => {
  for (const recordContents of [false, true]) {
    const h = harness(true, false, recordContents); start(h);
    h.fire("context", { messages: [] });
    h.fire("message_start", { message: assistant() });
    h.tick(4000); // Auxiliary compression occurs during context preparation.
    expect(h.events.some(e => e.event_type === "model_call.started")).toBe(false);
    h.fire("before_provider_request", { payload: {} });
    h.tick(10);
    h.fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "hello" } });
    h.tick(20); h.fire("message_end", { message: assistant() });
    expect(h.events.filter(e => e.event_type === "model_call.started")).toHaveLength(1);
    expect(h.events.find(e => e.event_type === "model_call.started")?.payload?.start_hook).toBe("before_provider_request");
    expect(h.events.find(e => e.event_type === "model_call.completed")?.payload).toMatchObject({ duration_ms: 30, time_to_first_token_ms: 10 });
    expect(h.events.filter(e => e.event_type === "model_call.request_content")).toHaveLength(recordContents ? 1 : 0);
  }
});
