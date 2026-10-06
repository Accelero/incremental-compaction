/** Host-side live replay: task sandboxes never receive Langfuse credentials. */
import { readFile, readdir, open } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { OtelExporter } from '../../pi-plugins/telemetry-core/src/otel.ts';
import { projectEvent } from '../../shared/otel/pi-langfuse.ts';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { langfuseConfig } from '../src/langfuse.ts';
import { writeJson } from '../src/artifacts.ts';
const batch = resolve(process.argv[2]);
const config = await langfuseConfig();
const exporter = new OtelExporter({ endpoint: new URL('/api/public/otel/v1/traces', config.url).href, headers: config.headers, project: projectEvent });
const offsets = new Map<string, number>();
let stopped = false;
process.on('SIGTERM', () => { stopped = true; });
process.on('SIGINT', () => { stopped = true; });
async function poll() {
  const manifest = JSON.parse(await readFile(join(batch, 'manifest.json'), 'utf8')) as { tasks: { manifest: string }[] };
  for (const task of manifest.tasks) {
    const output = join(batch, dirname(task.manifest));
    const files = await readdir(output, { recursive: true }).catch(() => [] as string[]);
    for (const name of files.filter(f => (f.startsWith('runner.') || f.startsWith('telemetry/')) && f.endsWith('.jsonl'))) {
      const path = join(output, name);
      const file = await open(path, 'r').catch((error: NodeJS.ErrnoException) => { if (error.code === 'EACCES' || error.code === 'ENOENT') return null; throw error; });
      if (!file) continue;
      try {
        let offset = offsets.get(path) ?? 0;
        const bytes = Buffer.alloc(Math.min(16 * 1024 * 1024, Math.max(0, (await file.stat()).size - offset)));
        const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
        const end = bytes.subarray(0, bytesRead).lastIndexOf(10);
        if (end < 0) continue;
        for (const line of bytes.subarray(0, end).toString().split('\n').filter(Boolean)) {
          exporter.enqueue(JSON.parse(line) as CanonicalEvent);
        }
        offset += end + 1; offsets.set(path, offset);
        await exporter.flush();
      } finally { await file.close(); }
    }
  }
}
try {
  do { await poll(); if (!stopped) await new Promise(r => setTimeout(r, 1000)); } while (!stopped);
  // Finish any backlog larger than one polling chunk.
  for (let i = 0; i < 100; i++) { const before = JSON.stringify([...offsets]); await poll(); if (before === JSON.stringify([...offsets])) break; }
} finally {
  await exporter.flush();
  await writeJson(join(batch, 'langfuse-live-replay.json'), { ...exporter.health, files: Object.fromEntries(offsets) });
}
