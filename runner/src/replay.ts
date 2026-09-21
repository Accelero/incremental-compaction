import { readFile, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { OtelExporter } from '../../pi-plugins/telemetry-core/src/otel.ts';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { projectEvent, PROJECTION_VERSION } from '../../shared/otel/pi-langfuse.ts';
import { langfuseConfig } from './langfuse.ts';
import { digest, writeJson } from './artifacts.ts';
try {
  if (!process.argv[2]) throw new Error('Usage: bun run experiments:replay path/to/batch');
  const dir = resolve(process.argv[2]);
  const batch = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as { tasks: { manifest: string }[] };
  const config = await langfuseConfig();
  const exporter = new OtelExporter({ endpoint: new URL('/api/public/otel/v1/traces', config.url).href, headers: config.headers, project: projectEvent });
  const inputs: Record<string, string> = {};
  for (const task of batch.tasks) {
    const output = join(dir, dirname(task.manifest));
    for (const file of (await readdir(output, { recursive: true })).filter(f => (f.startsWith('runner.') || f.startsWith('telemetry/')) && f.endsWith('.jsonl'))) {
      const text = await readFile(join(output, file), 'utf8'); inputs[join(dirname(task.manifest), file)] = digest(text);
      const events = text.trim().split('\n').map(line => JSON.parse(line) as CanonicalEvent);
      for (let i = 0; i < events.length; i += 64) { for (const event of events.slice(i, i+64)) exporter.enqueue(event); await exporter.flush(); }
    }
  }
  await writeJson(join(dir, 'langfuse-replay.json'), { projection: PROJECTION_VERSION, inputs, ...exporter.health });
  console.log(JSON.stringify(exporter.health));
  if (exporter.health.failed || exporter.health.dropped) process.exitCode = 1;
} catch (error) { console.error(error instanceof Error ? error.message : 'Replay failed'); process.exitCode = 1; }
