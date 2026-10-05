import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { modelCall, measure } from '../src/report-metrics.ts';
import { reportBatch, dashboard, groups } from '../src/report.ts';
import { scores, publishReport } from '../src/report-langfuse.ts';
function event(type: string, payload: CanonicalEvent['payload'], id = type): CanonicalEvent {
  return { schema_version: '1.0.0', event_id: id, event_type: type, run_id: 'run', session_id: 'session', recording_id: 'recording', sequence: 1, wall_time: '2026-09-27T00:00:00Z', monotonic_ns: '1', source: 'fixture', payload };
}
const usage = { input: 100, cacheRead: 200, cacheWrite: 0, output: 20, reasoning: 5, totalTokens: 320,
  cost: { input: .001, cacheRead: .002, cacheWrite: 0, output: .003, total: .006 } };
test('report accounting preserves unknowns, repairs only invalid reasoning subsets, and prices disjoint buckets', () => {
  const original = event('model_call.completed', { pi_version: '0.86.1', pi_usage: { ...usage, reasoning: 99 }, stop_reason: 'stop', provider: 'test', model: 'model' });
  const call = modelCall(original, 1, { id: 'p1', source: 'fixture', currency: 'USD', models: { 'test/model': { input: 1, output: 2, cache_read: .1, cache_write: 1 } } });
  expect(call.values.prompt_tokens_total).toBe(300); expect(call.values.reasoning_tokens).toBeNull();
  expect(call.values.derived_cost_usd).toBe(.00016); expect(call.issues).toContain('invalid:reasoning_exceeds_output');
  expect(original.payload?.pi_usage).toEqual({ ...usage, reasoning: 99 });
  expect(measure([10, null])).toEqual({ value: null, known_sum: 10, known: 1, total: 2 });
  expect(modelCall(event('model_call.completed', { pi_version: 'unknown', pi_usage: usage }), 1).values.total_tokens).toBeNull();
  expect(modelCall(event('model_call.completed', { pi_version: '0.86.1', stop_reason: 'error', pi_usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0 } }), 1).values.total_tokens).toBeNull();
});
test('reports deduplicate evidence, retain crash prefixes, render safely, and publish idempotent trace-linked scores', async () => {
  const base = await mkdtemp('/tmp/pi-report-'), dir = join(base, 'batch-fixture'), output = join(dir, 'incremental/1/task/output');
  await mkdir(output, { recursive: true });
  const record = { task_id: '<script>bad()</script>', condition_id: 'incremental', replicate: 1, run_id: 'run', status: 'timed_out', manifest: 'incremental/1/task/output/manifest.json' };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ batch_id: 'batch-fixture', suite_id: 'fixture', tasks: [record] }));
  await writeFile(join(output, 'manifest.json'), JSON.stringify({ main_calls: 1, pi_session_id: 'session', started_at: '2026-09-27T00:00:00Z', ended_at: '2026-09-27T00:00:02Z', metadata: { experiment_id: 'experiment', compaction_enabled: true }, condition: { compaction: { telemetry: true } } }));
  const call = event('model_call.completed', { pi_version: '0.86.1', pi_usage: usage, stop_reason: 'stop' });
  const lines = [call, call, event('incremental.capsule.started', {}), event('incremental.capsule.failed', { reason: 'invalid_json' }),
    { ...event('model_call.response_content', { body: 'PRIVATE PROMPT DO NOT COPY' }), content_record: true }].map(e => JSON.stringify(e));
  await writeFile(join(output, 'runner.test.jsonl.partial'), lines.join('\n') + '\n{"truncated":');
  const received: unknown[] = [];
  const server = Bun.serve({ port: 0, fetch: async request => { received.push(await request.json()); return Response.json({ id: 'ok' }); } });
  try {
    const first = await reportBatch(dir), second = await reportBatch(dir);
    expect(second).toEqual(first);
    expect(first.tasks[0].main.totals.total_tokens.value).toBeNull(); expect(first.tasks[0].main.totals.total_tokens.known_sum).toBe(320); expect(first.groups[0].main.totals.total_tokens.value).toBeNull();
    expect(first.tasks[0].duplicate_events).toBe(1); expect(first.tasks[0].malformed_lines).toBe(1);
    expect(first.groups[0].compression_failure_rate).toBeNull(); expect(first.tasks[0].evaluation).toBeNull();
    expect(first.pairs[0].status).toBe('missing_baseline');
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).not.toContain('<script>bad()'); expect(html).not.toContain('PRIVATE PROMPT'); expect(html).toContain('&lt;script&gt;');
    expect(JSON.stringify(first)).not.toContain('PRIVATE PROMPT');
    const a = structuredClone(first.tasks[0]), b = structuredClone(a);
    a.compression = { ...a.compression, known: true, attempts: 1, failures: 1 };
    b.compression = { ...b.compression, known: true, attempts: 9, failures: 1 };
    expect(groups([a,b])[0].compression_failure_rate).toBe(.2);
    const expected = scores(first.tasks[0], first);
    expect(expected.every(s => s.traceId === first.tasks[0].trace_id && s.metadata.experiment_id === 'experiment')).toBe(true);
    expect(scores(second.tasks[0], second)).toEqual(expected);
    await publishReport(first, { url: `http://127.0.0.1:${server.port}`, headers: {} });
    expect(received).toEqual(expected);
    await dashboard(base); expect(await readFile(join(base, 'report-dashboard.html'), 'utf8')).toContain('batch-fixture');
    const failing = Bun.serve({ port: 0, fetch: () => new Response('', { status: 503 }) });
    try { const error: unknown = await publishReport(first, { url: `http://127.0.0.1:${failing.port}`, headers: {} }).catch((e: unknown) => e); expect(error).toBeInstanceOf(Error); expect((error as Error).message).toContain('HTTP 503'); }
    finally { await failing.stop(true); }
  } finally { await server.stop(true); await rm(base, { recursive: true, force: true }); }
});
test('tool failure rates require complete recording and enabled CLI telemetry', async () => {
  const dir = await mkdtemp('/tmp/pi-tool-report-'), output = join(dir, 'output');
  await mkdir(output);
  const record = { task_id: 'task', condition_id: 'cli', replicate: 1, run_id: 'run', status: 'completed', manifest: 'output/manifest.json' };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ batch_id: 'tools', suite_id: 'fixture', tasks: [record] }));
  const completed = { ...event('tool_call.completed', { tool_name: 'bash', is_error: false }), correlation: { tool_call_id: 'shell' } };
  await writeFile(join(output, 'runner.tools.jsonl'), JSON.stringify(completed) + '\n');
  try {
    for (const [telemetry, status, expected] of [[false, 'complete', false], [true, 'incomplete', false], [true, 'complete', true]] as const) {
      await writeFile(join(output, 'manifest.json'), JSON.stringify({ telemetry_status: status, metadata: { file_tools_enabled: true, file_tools_implementation: 'stub' }, condition: { fileTools: { enabled: true, telemetry } } }));
      const report = await reportBatch(dir);
      expect(report.tasks[0].tool_coverage_complete).toBe(expected);
      expect(report.tasks[0].tool_metrics[0].failure_rate).toBe(expected ? 0 : null);
      expect(report.tasks[0].metadata.file_tools_enabled).toBe(true);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
