import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { otelId } from '../../pi-plugins/telemetry-core/src/otel.ts';
import { langfuseConfig } from './langfuse.ts';
import { writeJson } from './artifacts.ts';
interface Observation { id: string; traceId: string; type: string; parentObservationId: string | null; sessionId?: string; usageDetails?: Record<string, number> }
interface ExperimentItem { id: string; traceId: string; experimentId: string; experimentItemId: string }
export async function pages<T>(url: URL, headers: Record<string, string>): Promise<T[]> {
  const rows: T[] = []; const seen = new Set<string>();
  for (;;) {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000), redirect: 'error' });
    if (!response.ok) throw new Error(`Langfuse query failed: HTTP ${response.status}`);
    const body = await response.json() as { data: T[]; meta?: { cursor?: string } };
    rows.push(...body.data);
    const cursor = body.meta?.cursor;
    if (!cursor) break;
    if (seen.has(cursor)) throw new Error('Repeated Langfuse pagination cursor');
    seen.add(cursor); url.searchParams.set('cursor', cursor);
  }
  return rows;
}
export async function verifyBatch(batchDir: string, base: string, headers: Record<string, string>, timeoutMs = 120000) {
  const batch = JSON.parse(await readFile(join(batchDir, 'manifest.json'), 'utf8')) as { tasks: { run_id: string; manifest: string }[] };
  if (!batch.tasks.length) throw new Error('Batch has no task records');
  const results: { run_id: string; observations: number; experiment_id: string; pi_session_id: string }[] = [];
  for (const task of batch.tasks) {
    const manifest = JSON.parse(await readFile(join(batchDir, task.manifest), 'utf8')) as { pi_session_id: string; started_at: string; ended_at: string; main_calls: number; metadata: { experiment_id: string; task_id: string } };
    if (!manifest.pi_session_id) throw new Error(`Missing Pi session ID for ${task.run_id}`);
    const traceId = otelId(task.run_id, 32), rootId = otelId(`${task.run_id}:task`, 16), deadline = Date.now() + timeoutMs;
    let found = false;
    while (Date.now() < deadline) {
      const query = new URL('/api/public/v2/observations', base);
      query.search = new URLSearchParams({ traceId, fields: 'core,basic,usage', limit: '1000',
        fromStartTime: new Date(Date.parse(manifest.started_at) - 60000).toISOString(),
        toStartTime: new Date(Date.parse(manifest.ended_at) + 60000).toISOString() }).toString();
      const observations = await pages<Observation>(query, headers);
      if (observations.some(o => o.id === rootId && !o.parentObservationId) && observations.filter(o => o.type === 'GENERATION').length >= manifest.main_calls && observations.filter(o => o.type === 'GENERATION').every(o => o.sessionId === manifest.pi_session_id)) {
        const itemsUrl = new URL('/api/public/experiment-items', base);
        itemsUrl.search = new URLSearchParams({ experimentId: manifest.metadata.experiment_id, experimentItemId: manifest.metadata.task_id,
          fromStartTime: new Date(Date.parse(manifest.started_at) - 60000).toISOString(), toStartTime: new Date(Date.parse(manifest.ended_at) + 60000).toISOString(), limit: '100' }).toString();
        const items = await pages<ExperimentItem>(itemsUrl, headers);
        if (items.some(i => i.traceId === traceId && i.id === rootId && i.experimentId === manifest.metadata.experiment_id)) {
          results.push({ run_id: task.run_id, observations: observations.length, experiment_id: manifest.metadata.experiment_id, pi_session_id: manifest.pi_session_id }); found = true; break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    if (!found) throw new Error(`Langfuse did not expose the expected task trace and experiment item for ${task.run_id}`);
  }
  await writeJson(join(batchDir, 'langfuse-verification.json'), { status: 'passed', checked_at: new Date().toISOString(), tasks: results });
  return results;
}
if (import.meta.main) {
  try {
    const dir = process.argv[2]; if (!dir) throw new Error('Usage: bun run experiments:verify path/to/batch');
    const config = await langfuseConfig();
    const results = await verifyBatch(resolve(dir), config.url, config.headers, Number(process.env.LANGFUSE_VERIFY_TIMEOUT_MS ?? 120000));
    console.log(`Verified ${results.length} task traces and experiment items in Langfuse.`);
  } catch (error) { console.error(error instanceof Error ? error.message : 'Langfuse verification failed'); process.exitCode = 1; }
}
