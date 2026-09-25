import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyBatch, pages } from '../src/verify-langfuse.ts';
import { writeJson } from '../src/artifacts.ts';
import { otelId } from '../../pi-plugins/telemetry-core/src/otel.ts';

test('verification checks both a root/generations and the experiment-item link through documented APIs', async () => {
  const dir = await mkdtemp('/tmp/pi-verify-');
  const rootId = otelId('run:task', 16), traceId = otelId('run', 32);
  const server = Bun.serve({ port: 0, fetch: request => {
    const url = new URL(request.url);
    expect(request.headers.get('Authorization')).toBe('Basic test');
    expect(url.searchParams.has('fromStartTime')).toBe(true);
    if (url.pathname === '/api/public/v2/observations') return Response.json({ data: [
      { id: rootId, traceId, type: 'AGENT', parentObservationId: null }, { id: 'child', traceId, type: 'GENERATION', parentObservationId: rootId, sessionId: 'pi-session' },
    ], meta: {} });
    expect(url.pathname).toBe('/api/public/experiment-items');
    expect(url.searchParams.get('experimentId')).toBe('experiment');
    return Response.json({ data: [{ id: rootId, traceId, experimentId: 'experiment', experimentItemId: 'task' }], meta: {} });
  } });
  try {
    await writeJson(join(dir, 'manifest.json'), { tasks: [{ run_id: 'run', manifest: 'task.json' }] });
    await writeJson(join(dir, 'task.json'), { pi_session_id: 'pi-session', started_at: new Date().toISOString(), ended_at: new Date().toISOString(), main_calls: 1, metadata: { experiment_id: 'experiment', task_id: 'task' } });
    const results = await verifyBatch(dir, `http://127.0.0.1:${server.port}`, { Authorization: 'Basic test' });
    expect(results).toHaveLength(1);
  } finally { await server.stop(true); await rm(dir, { recursive: true, force: true }); }
});
test('API client follows cursors and rejects authentication failures', async () => {
  const server = Bun.serve({ port: 0, fetch: request => {
    const url = new URL(request.url);
    if (url.pathname === '/denied') return new Response('', { status: 401 });
    return Response.json({ data: [url.searchParams.has('cursor') ? 2 : 1], meta: url.searchParams.has('cursor') ? {} : { cursor: 'next' } });
  } });
  try {
    expect(await pages<number>(new URL(`http://127.0.0.1:${server.port}/ok`), {})).toEqual([1,2]);
    const error: unknown = await pages(new URL(`http://127.0.0.1:${server.port}/denied`), {}).catch(error => error as unknown);
    expect(error).toBeInstanceOf(Error); expect((error as Error).message).toContain('401');
  } finally { await server.stop(true); }
});
