import { mapPiUsage } from '../usage/pi.ts';
import type { CanonicalEvent, JsonObject } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { otelId, projectEvent as generic, type OtelSpan } from '../../pi-plugins/telemetry-core/src/otel.ts';

export const PROJECTION_VERSION = 'pi-langfuse/v4';
const text = (value: unknown) => typeof value === 'string' ? value : '';
const ns = (ms: number) => (BigInt(Math.max(0, Math.round(ms))) * 1_000_000n).toString();
/** Stateless projection for live export and replay. Consumes normalized usage only. */
export function projectEvent(event: CanonicalEvent): OtelSpan {
  const span: OtelSpan = generic(event);
  const metadata = event.run_metadata;
  if (!metadata?.experiment_id) return span;
  const payload = event.payload ?? {};
  const rootId = otelId(`${event.run_id}:task`, 16);
  const root = event.event_type === 'task.started' || event.event_type === 'task.completed';
  const attrs: Record<string, unknown> = {
    'langfuse.environment': 'experiment',
    'langfuse.experiment.id': metadata.experiment_id,
    'langfuse.experiment.name': metadata.experiment_name,
    'langfuse.experiment.dataset.id': metadata.dataset_id,
    'langfuse.experiment.item.id': metadata.task_id,
    'langfuse.experiment.item.root_observation_id': rootId,
    // Runner lifecycle events use a synthetic session ID, not a native Pi session.
    'langfuse.session.id': event.source === 'benchmark-runner' ? undefined : event.session_id,
    'langfuse.trace.name': metadata.task_id,
    'langfuse.version': metadata.code_version,
    'langfuse.observation.metadata.projection_version': PROJECTION_VERSION,
    'langfuse.observation.type': 'event',
  };
  for (const key of ['image_id', 'runtime_code_hash', 'batch_id', 'condition_id', 'replicate', 'config_hash', 'model', 'provider', 'reasoning', 'temperature_requested', 'threshold_tokens', 'history_context_tokens', 'compaction_enabled', 'native_compaction', 'failure_policy', 'compaction_pipeline', 'tools', 'timeout_seconds', 'file_tools_enabled', 'file_tools_implementation']) {
    attrs[`langfuse.trace.metadata.${key}`] = metadata[key];
    attrs[`langfuse.experiment.metadata.${key}`] = metadata[key];
  }
  if (root) {
    span.spanId = rootId;
    span.name = `task/${text(metadata.task_id)}`;
    attrs['langfuse.observation.type'] = 'agent';
    attrs['langfuse.observation.input'] = JSON.stringify({ task_id: metadata.task_id, prompt_sha256: payload.prompt_sha256 });
    if (event.event_type === 'task.completed') {
      attrs['langfuse.observation.output'] = JSON.stringify({ status: payload.status, evaluation: payload.evaluation ?? null });
      span.startTimeUnixNano = ns(Date.parse(text(payload.started_at)));
      if (payload.status !== 'completed') span.status = { code: 2, message: text(payload.status) };
    }
  } else {
    span.parentSpanId = rootId;
    const generation = ['model_call.completed', 'incremental.aux_call.completed', 'incremental.aux_call.failed'].includes(event.event_type);
    if (generation) {
      if (event.correlation?.model_call_id) span.spanId = otelId(`${event.run_id}:model:${event.correlation.model_call_id}`, 16);
      attrs['langfuse.observation.type'] = 'generation';
      attrs['langfuse.observation.model.name'] = payload.model;
      attrs['langfuse.observation.metadata.role'] = payload.role;
      attrs['langfuse.observation.metadata.usage_status'] = payload.usage_status;
      // Replay older immutable JSONL using its preserved Pi evidence and version.
      const estimate = payload.cost_estimate ?? mapPiUsage(payload.pi_usage ?? payload.usage_reported, {
        piVersion: text(payload.pi_version), successful: !event.event_type.endsWith('.failed') && !['error', 'aborted'].includes(text(payload.stop_reason)),
      }).cost_estimate;
      if (estimate && typeof estimate === 'object' && !Array.isArray(estimate)
        && estimate.source === 'pi_model_pricing' && estimate.currency === 'USD' && estimate.estimated === true) {
        attrs['langfuse.observation.cost_details'] = JSON.stringify(estimate.details);
        attrs['langfuse.observation.metadata.cost_source'] = estimate.source;
        attrs['langfuse.observation.metadata.cost_currency'] = estimate.currency;
        attrs['langfuse.observation.metadata.cost_estimated'] = true;
      }
      const usage = payload.usage_normalized;
      if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
        const units: JsonObject = {};
        for (const [target, source] of [['input', 'input_tokens'], ['input_cache_read', 'cache_read_tokens'], ['input_cache_write', 'cache_write_tokens']]) {
          if (typeof usage[source] === 'number') units[target] = usage[source];
        }
        const output = usage.output_tokens, reasoning = usage.reasoning_tokens;
        if (typeof output === 'number') {
          units.output = output - (typeof reasoning === 'number' ? reasoning : 0);
          if (typeof reasoning === 'number') units.output_reasoning = reasoning;
        }
        attrs['langfuse.observation.usage_details'] = JSON.stringify(units);
      }
    } else if (event.event_type === 'tool_call.completed') {
      attrs['langfuse.observation.type'] = 'tool';
      span.name = `tool/${text(payload.tool_name) || 'unknown'}`;
      for (const key of ['tool_name', 'actual_tool_name', 'implementation', 'implementation_version', 'invocation_surface', 'outcome', 'exit_code', 'error_code', 'synthetic']) attrs[`langfuse.observation.metadata.${key}`] = payload[key];
      if (event.correlation?.tool_call_id) span.spanId = otelId(`${event.run_id}:tool:${event.correlation.tool_call_id}`, 16);
      if (event.correlation?.parent_tool_call_id) span.parentSpanId = otelId(`${event.run_id}:tool:${event.correlation.parent_tool_call_id}`, 16);
    }
    if (event.content_record) {
      const toolId = event.correlation?.tool_call_id, modelId = event.correlation?.model_call_id;
      if (toolId) span.parentSpanId = otelId(`${event.run_id}:tool:${toolId}`, 16);
      else if (modelId) span.parentSpanId = otelId(`${event.run_id}:model:${modelId}`, 16);
      attrs[event.event_type.endsWith('.request_content') ? 'langfuse.observation.input' : 'langfuse.observation.output'] = JSON.stringify(payload.body);
      attrs['langfuse.observation.metadata.redaction_applied'] = true;
    }
    if (typeof payload.duration_ms === 'number') span.startTimeUnixNano = ns(Date.parse(event.wall_time) - payload.duration_ms);
    if (event.event_type.endsWith('.failed') || payload.is_error === true || ['error', 'aborted'].includes(text(payload.stop_reason))) {
      span.status = { code: 2, message: text(payload.error_code) || 'operation_failed' };
      if (payload.error_code) attrs['langfuse.observation.status_message'] = text(payload.error_code);
      const error = payload.provider_error;
      if (error && typeof error === 'object' && !Array.isArray(error)) {
        attrs['langfuse.observation.metadata.provider_error'] = JSON.stringify(error);
        attrs['langfuse.observation.level'] = 'ERROR';
        attrs['langfuse.observation.status_message'] = text(error.summary);
        span.status.message = text(error.summary) || 'operation_failed';
      }
    }
  }
  span.attributes.push(...Object.entries(attrs).filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => ({ key, value: { stringValue: typeof value === 'string' ? value : JSON.stringify(value) } })));
  return span;
}
