import { VERSION, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { jsonBytes, usagePayload } from "./measurements.ts";
import { flushTelemetry, createTelemetryProducer, type JsonObject } from "@incremental-compaction/telemetry-core/protocol";
import type { Correlation, EventType } from "./protocol.ts";
import { describeProviderError } from "@incremental-compaction/usage/errors";

export interface TelemetryOptions {
  enabled?: boolean | (() => boolean);
  recordContents?: boolean;
  exportContents?: boolean;
  /** Monotonic milliseconds. Injectable for deterministic contract tests. */
  now?: () => number;
  id?: () => string;
}

export function registerTelemetry(pi: ExtensionAPI, options: TelemetryOptions = {}) {
  const producer = createTelemetryProducer(pi.events, "pi-telemetry");
  const now = options.now ?? (() => performance.now());
  const id = options.id ?? (() => crypto.randomUUID());
  const enabled = () => typeof options.enabled === "function" ? options.enabled() : options.enabled !== false;
  let correlation: Correlation | undefined;
  let callIndex = 0;
  let turnCount = 0;
  let call: { id: string; index: number; started: number | null; first: number | null; startHook: string | null } | undefined;
  let compaction: { id: string; started: number } | undefined;
  const tools = new Map<string, { started: number; updates: number; modelCallId?: string }>();
  let lastCallId: string | undefined;

  // Every handler returns undefined, including mutable/intercepting Pi hooks.
  // Errors in instrumentation must never cancel tools, replace context, or abort Pi.
  const safe = <E>(fn: (event: E, ctx: ExtensionContext) => void) => (event: E, ctx: ExtensionContext): void => {
    try { if (enabled()) fn(event, ctx); } catch { /* fail open */ }
  };
  function emit(type: EventType, payload: JsonObject, extra: Partial<Correlation> = {}, localOnly = false) {
    if (!correlation) return;
    const { session_id, ...ids } = { ...correlation, ...extra };
    const operation_id = ids.tool_call_id ?? ids.compaction_id ?? ids.model_call_id ?? ids.turn_id ?? ids.agent_id ?? session_id;
    // Optional IDs must be absent rather than undefined: core accepts string correlations only.
    const related: Record<string, string> = { operation_id };
    for (const [key, value] of Object.entries(ids)) {
      if (value !== undefined) related[key] = value;
    }
    producer.emit({ event_type: type, session_id, correlation: related, payload,
      ...(localOnly ? { content_record: true, local_only: !options.exportContents } : {}) });
  }
  function prepareCall() {
    call = { id: id(), index: ++callIndex, started: null, first: null, startHook: null };
    lastCallId = call.id;
    return call;
  }
  function context(ctx: ExtensionContext) {
    const usage = ctx.getContextUsage();
    return {
      estimated_tokens: usage?.tokens ?? null,
      window: usage?.contextWindow ?? ctx.model?.contextWindow ?? null,
      fraction: usage?.percent === null || usage?.percent === undefined ? null : usage.percent / 100,
      measurement: "pi_context_estimate",
    };
  }
  pi.on("session_start", safe((event, ctx) => {
    correlation = { session_id: ctx.sessionManager.getSessionId() };
    call = undefined; compaction = undefined; lastCallId = undefined; tools.clear();
    // Counters are monotonic for this adapter instance, even across session replacement.
    emit("session.started", { reason: event.reason });
  }));
  pi.on("session_shutdown", async event => {
    try {
      if (!enabled()) return;
      emit("session.ended", { reason: event.reason });
      correlation = undefined; call = undefined; compaction = undefined; tools.clear();
      await flushTelemetry(pi.events);
    } catch { /* fail open */ }
  });
  pi.on("agent_start", safe(() => {
    if (!correlation) return;
    correlation = { session_id: correlation.session_id, agent_id: id() };
    emit("agent.started", {});
  }));
  pi.on("agent_end", safe(() => { emit("agent.ended", {}); }));
  pi.on("agent_settled", safe(() => {
    if (!correlation) return;
    emit("agent.settled", {});
    correlation = { session_id: correlation.session_id };
    call = undefined; lastCallId = undefined; tools.clear();
  }));
  pi.on("turn_start", safe(event => {
    if (!correlation) return;
    correlation.turn_id = id();
    lastCallId = undefined;
    emit("turn.started", { pi_turn_index: event.turnIndex, turn_count: ++turnCount });
  }));
  pi.on("turn_end", safe(event => {
    emit("turn.completed", { pi_turn_index: event.turnIndex, tool_result_count: event.toolResults.length });
    if (correlation) delete correlation.turn_id;
  }));
  pi.on("context", safe((event, ctx) => {
    const current = call ?? prepareCall();
    emit("context.sampled", { ...context(ctx), message_count: event.messages.length, phase: "before_call" }, { model_call_id: current.id });
  }));
  pi.on("message_start", safe(event => {
    if (event.message.role === "assistant" && !call) prepareCall();
  }));
  pi.on("before_provider_request", safe(event => {
    const current = call ?? prepareCall();
    if (current.started === null) {
      current.started = now();
      current.startHook = "before_provider_request";
      emit("model_call.started", { role: "main", call_index: current.index, start_hook: current.startHook }, { model_call_id: current.id });
    }
    if (!options.recordContents) return;
    emit("model_call.request_content", { role: "main", call_index: current.index,
      capture_stage: "before_provider_request", redaction_applied: true,
      body: JSON.parse(JSON.stringify(event.payload)) as JsonObject }, { model_call_id: current.id }, true);
  }));
  pi.on("message_update", safe(event => {
    const update = event.assistantMessageEvent;
    if (!call || call.first !== null) return;
    if ((update.type === "text_delta" || update.type === "thinking_delta" || update.type === "toolcall_delta") && update.delta.length > 0) {
      call.first = now();
      emit("model_call.first_token", {
        role: "main", call_index: call.index,
        time_to_first_token_ms: call.started === null ? null : call.first - call.started,
        definition: "start_hook_to_first_nonempty_text_thinking_or_tool_delta", start_hook: call.startHook,
      }, { model_call_id: call.id });
    }
  }));
  pi.on("message_end", safe(event => {
    const message = event.message;
    if (message.role !== "assistant") return;
    const current = call ?? prepareCall();
    call = undefined;
    if (options.recordContents) emit("model_call.response_content", { role: "main", call_index: current.index,
      redaction_applied: true, body: JSON.parse(JSON.stringify(message)) as JsonObject }, { model_call_id: current.id }, true);
    emit("model_call.completed", {
      role: "main", call_index: current.index, provider: message.provider, model: message.model,
      stop_reason: message.stopReason,
      status: ["stop", "length", "toolUse"].includes(message.stopReason) ? "completed" : message.stopReason,
      duration_ms: current.started === null ? null : now() - current.started,
      time_to_first_token_ms: current.first === null || current.started === null ? null : current.first - current.started,
      ...usagePayload(message.usage, VERSION, ["stop", "length", "toolUse"].includes(message.stopReason)),
      provider_request_attempt_count: null,
      ...(["error", "aborted"].includes(message.stopReason) ? { provider_error: describeProviderError(message.errorMessage) } : {}),
    }, { model_call_id: current.id });
  }));
  pi.on("tool_execution_start", safe(event => {
    tools.set(event.toolCallId, { started: now(), updates: 0, modelCallId: lastCallId });
    emit("tool_call.started", { tool_name: event.toolName, actual_tool_name: event.toolName, invocation_surface: "native", implementation: "pi_builtin", implementation_version: VERSION, argument_json_bytes: jsonBytes(event.args) },
      { tool_call_id: event.toolCallId, model_call_id: lastCallId });
  }));
  pi.on("tool_execution_update", safe(event => {
    const tool = tools.get(event.toolCallId);
    if (tool) tool.updates++;
  }));
  pi.on("tool_execution_end", safe(event => {
    const tool = tools.get(event.toolCallId);
    tools.delete(event.toolCallId);
    if (options.recordContents) emit("tool_call.result_content", { tool_name: event.toolName, redaction_applied: true,
      body: JSON.parse(JSON.stringify(event.result)) as JsonObject }, { tool_call_id: event.toolCallId, model_call_id: tool?.modelCallId }, true);
    emit("tool_call.completed", {
      tool_name: event.toolName, is_error: event.isError,
      actual_tool_name: event.toolName, invocation_surface: "native", implementation: "pi_builtin", implementation_version: VERSION,
      duration_ms: tool ? now() - tool.started : null,
      update_count: tool?.updates ?? null, result_json_bytes: jsonBytes(event.result),
      nested_usage: null,
    }, { tool_call_id: event.toolCallId, model_call_id: tool?.modelCallId });
  }));
  pi.on("tool_result", safe(event => {
    emit("tool_call.result", { tool_name: event.toolName, is_error: event.isError, content_json_bytes: jsonBytes(event.content) },
      { tool_call_id: event.toolCallId, model_call_id: lastCallId });
  }));
  pi.on("session_before_compact", safe(event => {
    compaction = { id: id(), started: now() };
    emit("compaction.started", {
      reason: event.reason, will_retry: event.willRetry, tokens_before: event.preparation.tokensBefore,
    }, { compaction_id: compaction.id });
  }));
  pi.on("session_compact", safe((event, ctx) => {
    const current = compaction; compaction = undefined;
    emit("compaction.completed", {
      reason: event.reason, will_retry: event.willRetry, from_extension: event.fromExtension,
      role: event.fromExtension ? null : "aux_traditional_compaction",
      tokens_before: event.compactionEntry.tokensBefore, context_after: context(ctx),
      duration_ms: current ? now() - current.started : null,
      ...usagePayload(event.compactionEntry.usage, VERSION, true),
      usage_scope: "compaction_total", // May aggregate multiple summarizer requests.
    }, { compaction_id: current?.id ?? id() });
  }));
  pi.on("session_compact_failed", safe(event => {
    const current = compaction; compaction = undefined;
    emit("compaction.failed", {
      reason: event.reason, will_retry: event.willRetry, from_extension: event.fromExtension,
      aborted: event.aborted, duration_ms: current ? now() - current.started : null,
      ...usagePayload(null, VERSION, false),
    }, { compaction_id: current?.id ?? id() });
  }));
  pi.on("model_select", safe(event => {
    emit("model.changed", {
      provider: event.model.provider, model: event.model.id, source: event.source,
      previous_provider: event.previousModel?.provider ?? null, previous_model: event.previousModel?.id ?? null,
    });
  }));
}
