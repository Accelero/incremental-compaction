import { test, expect } from 'bun:test';
import { projectEvent } from './pi-langfuse.ts';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
const event: CanonicalEvent = { schema_version: '1.0.0', event_id: 'event', run_id: 'run', recording_id: 'recording', session_id: 'session', sequence: 1,
  wall_time: '2026-09-21T00:00:01.000Z', monotonic_ns: '1000000000', source: 'pi-telemetry', event_type: 'model_call.completed',
  run_metadata: { experiment_id: 'experiment', experiment_name: 'condition', dataset_id: 'suite', task_id: 'task', batch_id: 'batch' },
  payload: { role: 'main', model: 'luna', duration_ms: 123, usage_normalized: { input_tokens: 10, output_tokens: 8, reasoning_tokens: 3, cache_read_tokens: 4, cache_write_tokens: 2, total_tokens: 24 } } };
test('generation projection uses disjoint token buckets without changing source usage', () => {
  const before = structuredClone(event), span = projectEvent(event);
  const usage = JSON.parse(span.attributes.find(a => a.key === 'langfuse.observation.usage_details')?.value.stringValue ?? '{}') as Record<string, number>;
  expect(usage).toEqual({ input: 10, input_cache_read: 4, input_cache_write: 2, output: 5, output_reasoning: 3 });
  expect(Object.values(usage).reduce((a,b) => a+b, 0)).toBe(24);
  expect(event).toEqual(before); expect(projectEvent(structuredClone(event))).toEqual(span);
  expect(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)).toBe(123000000n);
});
test('unknown reasoning stays absent in export and root identity is stable through completion', () => {
  const unknown = structuredClone(event);
  unknown.payload = { usage_normalized: { input_tokens: null, output_tokens: 8, reasoning_tokens: null } };
  const span = projectEvent(unknown);
  expect(span.attributes.find(a => a.key === 'langfuse.observation.usage_details')?.value.stringValue).toBe('{"output":8}');
  const start = projectEvent({ ...event, event_type: 'task.started' });
  const finish = projectEvent({ ...event, event_type: 'task.completed', payload: { started_at: '2026-09-21T00:00:00.000Z', status: 'timed_out' } });
  expect(start.spanId).toBe(finish.spanId); expect(finish.parentSpanId).toBeUndefined(); expect(finish.status?.code).toBe(2);
});
