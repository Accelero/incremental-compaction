import { expect, test } from 'bun:test';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { toolAttempts, summarizeTools } from '../src/tool-metrics.ts';
function event(id: string, type: string, payload: CanonicalEvent['payload']): CanonicalEvent {
  return { schema_version: '1.0.0', event_id: `${id}-${type}`, event_type: type, run_id: 'run', recording_id: 'r', sequence: 1, session_id: 's',
    wall_time: '2026-10-05T00:00:00Z', monotonic_ns: '1', source: 'pi-telemetry', correlation: { tool_call_id: id }, payload };
}
test('tool metrics count operations once and distinguish shell, native, CLI, synthetic and unknown outcomes', () => {
  const p = { tool_name: 'edit', implementation: 'replacement', implementation_version: '1', invocation_surface: 'cli' };
  const events = [event('cli1', 'tool_call.started', p), event('cli1', 'tool_call.completed', { ...p, is_error: true, duration_ms: 5 }),
    event('cli1', 'tool_call.completed', { ...p, is_error: true, duration_ms: 5 }), event('cli2', 'tool_call.completed', { ...p, is_error: false, duration_ms: 10 }),
    event('bash', 'tool_call.completed', { tool_name: 'bash', is_error: true }), event('native', 'tool_call.completed', { tool_name: 'edit', is_error: false }),
    event('stub', 'tool_call.completed', { ...p, implementation: 'stub', is_error: true }), event('cancel', 'tool_call.completed', { ...p, outcome: 'cancelled', is_error: false })];
  const rows = summarizeTools(toolAttempts(events), true);
  expect(rows.find(r => r.implementation === 'replacement')).toMatchObject({ attempts: 3, successes: 1, failures: 1, cancelled: 1, failure_rate: .5 });
  expect(rows.find(r => r.implementation === 'stub')?.failure_rate).toBeNull();
  expect(rows.find(r => r.surface === 'native' && r.tool === 'edit')?.failure_rate).toBe(0);
  expect(rows.filter(r => r.tool === 'edit').reduce((n,r) => n + r.attempts, 0)).toBe(5);
  expect(summarizeTools(toolAttempts([...events, event('unfinished', 'tool_call.started', p)]), true).find(r => r.implementation === 'replacement')?.failure_rate).toBeNull();
  expect(summarizeTools(toolAttempts(events), false).every(r => r.failure_rate === null)).toBe(true);
});
