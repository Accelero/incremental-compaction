import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { distribution } from './report-metrics.ts';
export interface ToolAttempt { id: string; tool: string; implementation: string; version: string; surface: string; synthetic: boolean;
  outcome: 'success' | 'error' | 'cancelled' | 'unknown'; duration_ms: number | null }
export function toolAttempts(events: CanonicalEvent[]): ToolAttempt[] {
  const attempts = new Map<string, ToolAttempt>();
  for (const event of events) {
    if (!['tool_call.started', 'tool_call.completed', 'tool_call.incomplete'].includes(event.event_type)) continue;
    const p = event.payload ?? {}, id = event.correlation?.tool_call_id;
    if (!id || typeof p.tool_name !== 'string') continue;
    const previous = attempts.get(id);
    if (previous && event.event_type !== 'tool_call.completed') continue;
    const terminal = event.event_type === 'tool_call.completed';
    const outcome = !terminal ? 'unknown' : p.outcome === 'cancelled' ? 'cancelled' : p.is_error === true ? 'error' : p.is_error === false ? 'success' : 'unknown';
    attempts.set(id, { id, tool: p.tool_name, implementation: typeof p.implementation === 'string' ? p.implementation : 'pi_builtin',
      version: typeof p.implementation_version === 'string' ? p.implementation_version : 'unknown', surface: typeof p.invocation_surface === 'string' ? p.invocation_surface : 'native',
      synthetic: p.synthetic === true || p.implementation === 'stub' || p.implementation === 'fixture', outcome,
      duration_ms: terminal && typeof p.duration_ms === 'number' && Number.isFinite(p.duration_ms) ? p.duration_ms : null });
  }
  return [...attempts.values()];
}
export function summarizeTools(attempts: ToolAttempt[], coverageComplete: boolean) {
  const keys = [...new Set(attempts.map(a => JSON.stringify([a.tool, a.implementation, a.version, a.surface, a.synthetic])))];
  return keys.map(key => {
    const rows = attempts.filter(a => JSON.stringify([a.tool, a.implementation, a.version, a.surface, a.synthetic]) === key);
    const first = rows[0], successes = rows.filter(a => a.outcome === 'success').length, failures = rows.filter(a => a.outcome === 'error').length;
    const unknown = rows.filter(a => a.outcome === 'unknown').length;
    return { tool: first.tool, implementation: first.implementation, version: first.version, surface: first.surface, synthetic: first.synthetic,
      attempts: rows.length, successes, failures, cancelled: rows.filter(a => a.outcome === 'cancelled').length, unknown,
      failure_rate: coverageComplete && !unknown && !first.synthetic && successes + failures > 0 ? failures / (successes + failures) : null,
      latency: distribution(rows.map(a => a.duration_ms)) };
  });
}
