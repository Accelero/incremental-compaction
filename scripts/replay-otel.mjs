// Run with Bun: bun scripts/replay-otel.mjs URL events.jsonl [...events.jsonl]
import { readFileSync } from 'node:fs';
import { OtelExporter } from '../pi-plugins/telemetry-core/src/otel.ts';
const [endpoint, ...files] = process.argv.slice(2);
if (!endpoint || !files.length) throw new Error('Expected OTLP traces URL and canonical JSONL files');
const exporter = new OtelExporter({ endpoint });
for (const file of files) {
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
    exporter.enqueue(JSON.parse(line));
    await exporter.flush();
  }
}
console.log(JSON.stringify(exporter.health));
if (exporter.health.failed || exporter.health.dropped) process.exitCode = 1;
