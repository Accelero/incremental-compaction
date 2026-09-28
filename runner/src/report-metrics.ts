import { mapPiUsage } from '../../shared/usage/pi.ts';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';

export const REPORT_VERSION = 'experiment-report/v1';
export const obj = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const num = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export const str = (value: unknown): string => typeof value === 'string' ? value : '';
export const fields = ['input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'prompt_tokens_total', 'total_tokens', 'estimated_cost_usd', 'derived_cost_usd', 'duration_ms'] as const;
export type Field = typeof fields[number];
export interface Pricing { id: string; source: string; currency: 'USD'; models: Record<string, { input: number; output: number; cache_read: number; cache_write: number }> }
export interface Call { role: 'main' | 'aux'; index: number; model: string; provider: string; status: string; wall_time: string; values: Record<Field, number | null>; issues: string[] }
export interface Measure { value: number | null; known_sum: number; known: number; total: number }
export function measure(values: (number | null)[]): Measure {
  const known = values.filter((n): n is number => n !== null);
  const sum = known.reduce((a, b) => a + b, 0);
  return { value: known.length === values.length ? sum : null, known_sum: sum, known: known.length, total: values.length };
}
export function combineMeasures(items: Measure[]): Measure {
  return { value: items.every(m => m.value !== null) ? items.reduce((n, m) => n + (m.value ?? 0), 0) : null,
    known_sum: items.reduce((n, m) => n + m.known_sum, 0), known: items.reduce((n, m) => n + m.known, 0), total: items.reduce((n, m) => n + m.total, 0) };
}
export function distribution(values: (number | null)[]) {
  const known = values.filter((n): n is number => n !== null).sort((a, b) => a - b);
  const percentile = (p: number) => known.length ? known[Math.max(0, Math.ceil(known.length * p) - 1)] : null;
  return { count: known.length, missing: values.length - known.length, mean: known.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
    median: percentile(.5), p95: percentile(.95), max: percentile(1) };
}
export function modelCall(event: CanonicalEvent, index: number, pricing?: Pricing): Call {
  const p = obj(event.payload), source = p.pi_usage ?? p.usage_reported;
  let mapped = mapPiUsage(source, { piVersion: str(p.pi_version), successful: !['error', 'aborted'].includes(str(p.stop_reason)) });
  const issues = [...mapped.usage_issues];
  // A contradictory reasoning subset must not erase independent, valid billing buckets.
  // Only the pinned mapping is used; the original source evidence is never modified.
  if (issues.includes('invalid:reasoning_exceeds_output')) mapped = mapPiUsage({ ...obj(source), reasoning: null }, { piVersion: str(p.pi_version), successful: !['error', 'aborted'].includes(str(p.stop_reason)) });
  const usage = obj(mapped.usage_normalized);
  const values = Object.fromEntries(fields.map(field => [field, num(usage[field])])) as Record<Field, number | null>;
  values.duration_ms = num(p.duration_ms);
  values.estimated_cost_usd = mapped.cost_estimate?.details.total ?? null;
  const model = str(p.model), provider = str(p.provider), rate = pricing?.models[`${provider}/${model}`];
  const { input_tokens: input, output_tokens: output, cache_read_tokens: read, cache_write_tokens: write } = values;
  values.derived_cost_usd = rate && input !== null && output !== null && read !== null && write !== null
    ? (input * rate.input + output * rate.output + read * rate.cache_read + write * rate.cache_write) / 1e6 : null;
  return { role: event.event_type === 'model_call.completed' ? 'main' : 'aux', index, model, provider,
    status: str(p.stop_reason), wall_time: event.wall_time, values, issues };
}
export function summarizeCalls(calls: Call[]) {
  return { calls: calls.length, totals: Object.fromEntries(fields.map(key => [key, measure(calls.map(c => c.values[key]))])) as Record<Field, Measure>,
    context: distribution(calls.map(c => c.values.prompt_tokens_total)),
    cache_hit_requests: calls.filter(c => (c.values.cache_read_tokens ?? 0) > 0).length,
    unknown_cache_requests: calls.filter(c => c.values.cache_read_tokens === null).length,
    usage_issue_calls: calls.filter(c => c.issues.length > 0).length };
}
export const failureReasons = ['invalid_json', 'invalid_schema', 'block_count_mismatch', 'block_identity_mismatch', 'invalid_block', 'output_limit', 'provider_error', 'timeout_or_abort', 'pipeline_failed'] as const;
export function failureReason(event: CanonicalEvent, events: CanonicalEvent[]): string {
  const reason = str(event.payload?.reason);
  if (failureReasons.some(r => r === reason) && reason !== 'pipeline_failed') return reason;
  const aux = events.find(e => e.event_type === 'incremental.aux_call.failed' && e.correlation?.capsule_id === event.correlation?.capsule_id);
  if (aux?.payload?.stop_reason === 'length') return 'output_limit';
  if (aux?.payload?.stop_reason === 'aborted') return 'timeout_or_abort';
  return aux ? 'provider_error' : 'pipeline_failed';
}
