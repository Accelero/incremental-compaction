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

test('safe provider failures appear in Langfuse status and metadata', () => {
  const span = projectEvent({ ...event, payload: { stop_reason: 'error', provider_error: { http_status: 402, category: 'payment_required', summary: 'Provider requires credits or payment.' } } });
  expect(span.status).toEqual({ code: 2, message: 'Provider requires credits or payment.' });
  expect(span.attributes.find(a => a.key === 'langfuse.observation.metadata.provider_error')?.value.stringValue).toContain('402');
});

test('content records become linked input/output observations without duplicated usage', () => {
  const completed = { ...event, correlation: { model_call_id: 'call' } };
  const generation = projectEvent(completed);
  const request = projectEvent({ ...completed, event_id: 'request', event_type: 'model_call.request_content', content_record: true, payload: { body: { messages: [{ role: 'user', content: 'hello' }] } } });
  expect(request.parentSpanId).toBe(generation.spanId);
  expect(request.attributes.find(a => a.key === 'langfuse.observation.input')?.value.stringValue).toContain('hello');
  expect(request.attributes.some(a => a.key === 'langfuse.observation.usage_details')).toBe(false);
  expect(request.attributes.find(a => a.key === 'langfuse.observation.type')?.value.stringValue).toBe('event');
});

test('native Pi sessions group traces while batch remains metadata', () => {
  const attr = (value: CanonicalEvent, key: string) => projectEvent(value).attributes.find(a => a.key === key)?.value.stringValue;
  expect(attr(event, 'langfuse.session.id')).toBe('session');
  expect(attr({ ...event, session_id: 'second-session', run_id: 'second-run' }, 'langfuse.session.id')).toBe('second-session');
  expect(attr(event, 'langfuse.trace.metadata.batch_id')).toBe('batch');
  for (const event_type of ['task.started', 'task.completed']) {
    expect(attr({ ...event, source: 'benchmark-runner', session_id: 'run', event_type, payload: { started_at: event.wall_time } }, 'langfuse.session.id')).toBeUndefined();
  }
});

test('main and auxiliary generations export Pi costs once, including replay of old evidence', () => {
  const estimate = { source: 'pi_model_pricing', currency: 'USD', estimated: true,
    details: { input: 0.1, output: 0.2, input_cache_read: 0.03, input_cache_write: 0.04, total: 0.37 } };
  for (const event_type of ['model_call.completed', 'incremental.aux_call.completed']) {
    const span = projectEvent({ ...event, event_type, payload: { ...event.payload, cost_estimate: estimate } });
    expect(JSON.parse(span.attributes.find(a => a.key === 'langfuse.observation.cost_details')?.value.stringValue ?? '{}')).toEqual(estimate.details);
    expect(span.attributes.find(a => a.key === 'langfuse.observation.metadata.cost_estimated')?.value.stringValue).toBe('true');
  }
  const usage = { input: 10, output: 8, reasoning: 3, cacheRead: 4, cacheWrite: 2, totalTokens: 24,
    cost: { input: 0.1, output: 0.2, cacheRead: 0.03, cacheWrite: 0.04, total: 0.37 } };
  for (const field of ['pi_usage', 'usage_reported']) {
    const span = projectEvent({ ...event, payload: { pi_version: '0.86.1', [field]: usage } });
    expect(JSON.parse(span.attributes.find(a => a.key === 'langfuse.observation.cost_details')?.value.stringValue ?? '{}')).toEqual(estimate.details);
  }
  for (const event_type of ['model_call.request_content', 'model_call.response_content', 'tool_call.completed']) {
    expect(projectEvent({ ...event, event_type, payload: { cost_estimate: estimate } }).attributes.some(a => a.key === 'langfuse.observation.cost_details')).toBe(false);
  }
  expect(projectEvent(event).attributes.some(a => a.key === 'langfuse.observation.cost_details')).toBe(false);
});

test('CLI tool outcomes are named and nested under bash without duplicate tool observations', () => {
  const shell = projectEvent({ ...event, event_type: 'tool_call.completed', correlation: { tool_call_id: 'bash' }, payload: { tool_name: 'bash' } });
  const cli = projectEvent({ ...event, event_type: 'tool_call.completed', correlation: { tool_call_id: 'cli-operation', parent_tool_call_id: 'bash' },
    payload: { tool_name: 'edit', implementation: 'stub', invocation_surface: 'cli', is_error: true, error_code: 'not_implemented', duration_ms: 5 } });
  expect(cli.name).toBe('tool/edit'); expect(cli.parentSpanId).toBe(shell.spanId); expect(cli.spanId).not.toBe(shell.spanId);
  expect(cli.status?.code).toBe(2); expect(cli.status?.message).toBe('not_implemented');
  expect(cli.attributes.find(a => a.key === 'langfuse.observation.metadata.implementation')?.value.stringValue).toBe('stub');
  const start = projectEvent({ ...event, event_type: 'tool_call.started', payload: { tool_name: 'edit' } });
  expect(start.attributes.find(a => a.key === 'langfuse.observation.type')?.value.stringValue).toBe('event');
});
