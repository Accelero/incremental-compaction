import { test, expect } from 'bun:test';
import { mkdtemp, readFile, rm, readdir, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runSuite } from '../src/suite.ts';
import { copyWorkspace } from '../src/artifacts.ts';
import type { OtelSpan } from '../../pi-plugins/telemetry-core/src/otel.ts';
import { setup } from '../src/setup.ts';

test('suite copies fresh workspaces and exports Langfuse experiment roots, generations, tools and capsules', async () => {
  const dir = await mkdtemp('/tmp/pi-suite-test-');
  const spans: OtelSpan[] = [];
  const headers: string[] = [];
  const server = Bun.serve({ port: 0, fetch: async request => {
    headers.push(request.headers.get('x-langfuse-ingestion-version') ?? '');
    expect(request.headers.get('Authorization')).toBe('Basic fixture');
    const body = await request.json() as { resourceSpans: { scopeSpans: { spans: OtelSpan[] }[] }[] };
    for (const r of body.resourceSpans) for (const s of r.scopeSpans) spans.push(...s.spans);
    return Response.json({});
  } });
  const oldEndpoint = process.env.PI_TELEMETRY_OTEL_ENDPOINT, oldHeaders = process.env.PI_TELEMETRY_OTEL_HEADERS;
  process.env.PI_TELEMETRY_OTEL_ENDPOINT = `http://127.0.0.1:${server.port}/api/public/otel/v1/traces`;
  process.env.PI_TELEMETRY_OTEL_HEADERS = JSON.stringify({ Authorization: 'Basic fixture', 'x-langfuse-ingestion-version': '4' });
  try {
    const result = await runSuite(resolve('configs/experiments/smoke.json'), dir, true);
    expect(result.records).toHaveLength(4);
    expect(result.records.every(r => r.status === 'completed')).toBe(true);
    const attrs = (s: OtelSpan) => Object.fromEntries(s.attributes.map(a => [a.key, a.value.stringValue]));
    const experiments = new Set(spans.map(s => attrs(s)['langfuse.experiment.id']));
    expect(experiments.size).toBe(2); expect([...experiments].every(v => typeof v === 'string' && v.length > 0)).toBe(true);
    const roots = spans.filter(s => !s.parentSpanId);
    expect(new Set(roots.map(s => s.spanId)).size).toBe(4);
    for (const span of spans) {
      const a = attrs(span);
      expect(roots.some(root => root.traceId === span.traceId && root.spanId === a['langfuse.experiment.item.root_observation_id'])).toBe(true);
      expect(a['langfuse.experiment.dataset.id']).toBe('pi-smoke-v1');
    }
    expect(spans.some(s => attrs(s)['langfuse.observation.type'] === 'generation')).toBe(true);
    expect(spans.some(s => attrs(s)['langfuse.observation.type'] === 'tool')).toBe(true);
    expect(headers.every(h => h === '4')).toBe(true);
    for (const record of result.records) {
      const manifest = JSON.parse(await readFile(join(result.batchDir, record.manifest), 'utf8')) as { export_status: string; telemetry_status: string; workspace_before: Record<string, string>; capsule_count: number; evaluation: unknown };
      expect(manifest.export_status).toBe('submitted'); expect(manifest.telemetry_status).toBe('complete');
      expect(manifest.workspace_before).not.toHaveProperty('result.txt'); expect(manifest.evaluation).toBeNull();
      if (record.task_id === 'compact-notes') expect(manifest.capsule_count).toBe(record.condition_id === 'incremental' ? 2 : 0);
      if (record.task_id === 'write-file') expect(await readFile(join(result.batchDir, record.condition_id, '1/write-file/workspace/result.txt'), 'utf8')).toBe('ORBIT blue\n');
    }
    expect(await readdir(resolve('runner/fixtures/repo'))).toEqual(['README.txt']);
  } finally {
    if (oldEndpoint === undefined) delete process.env.PI_TELEMETRY_OTEL_ENDPOINT; else process.env.PI_TELEMETRY_OTEL_ENDPOINT = oldEndpoint;
    if (oldHeaders === undefined) delete process.env.PI_TELEMETRY_OTEL_HEADERS; else process.env.PI_TELEMETRY_OTEL_HEADERS = oldHeaders;
    await server.stop(true); await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test('workspace copy rejects symlinks instead of letting a task escape into host data', async () => {
  const dir = await mkdtemp('/tmp/pi-copy-test-');
  try {
    await writeFile(join(dir, 'source.txt'), 'safe'); await symlink('/etc', join(dir, 'escape'));
    const error: unknown = await copyWorkspace(dir, `${dir}-copy`).catch(error => error as unknown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('symlinks');
  } finally { await rm(dir, { recursive: true, force: true }); await rm(`${dir}-copy`, { recursive: true, force: true }); }
});

test('headless initialization generates private credentials and never silently rotates them', async () => {
  const dir = await mkdtemp('/tmp/pi-setup-test-');
  try {
    await setup(dir);
    const before = await readFile(join(dir, '.env'), 'utf8');
    expect(before).toContain('LANGFUSE_ADMIN_PASSWORD=');
    expect(await readFile(join(dir, '.secrets/pi.env'), 'utf8')).toContain('x-langfuse-ingestion-version');
    const error: unknown = await setup(dir).catch(error => error as unknown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('already exists');
    expect(await readFile(join(dir, '.env'), 'utf8')).toBe(before);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
