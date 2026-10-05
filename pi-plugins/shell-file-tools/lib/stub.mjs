import { randomUUID } from 'node:crypto';
import { sendFeedback } from './feedback.mjs';
export async function runStub(operation, args) {
const tool = `pi-file-${operation}`;
if (!['read', 'edit', 'write'].includes(operation)) {
  process.stderr.write('Unknown placeholder operation\n'); process.exitCode = 2;
} else if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`${tool} [--feedback-test] [PATH]\nPlaceholder: normal operations return not_implemented without reading or changing files.\n--feedback-test emits synthetic JSON feedback (including an edit diff) and exits successfully; no files are read or changed.\nPi feedback is optional; standalone use requires only Node.js.\n`);
} else {
  const synthetic = args.includes('--feedback-test'), path = args.find(arg => !arg.startsWith('-')) ?? 'fixture.txt';
  const started = performance.now(), operationId = randomUUID();
  let sequence = 0;
  const emit = (phase, extra = {}) => sendFeedback({ version: 1, event_id: randomUUID(), operation_id: operationId,
    sequence: ++sequence, timestamp: new Date().toISOString(), tool, operation, phase,
    implementation: synthetic ? 'fixture' : 'stub', implementation_version: '0.1.0', synthetic,
    presentation: { kind: operation, label: `${synthetic ? 'Synthetic ' : ''}${operation}`, summary: `${tool} ${path}` },
    input: { cwd: process.cwd(), files: [{ path }] }, ...extra });
  await emit('started');
  if (synthetic) {
    await emit('updated', { progress: { summary: 'Synthetic feedback test; no file operation', completed: 1, total: 1 } });
    await emit('completed', { result: { status: 'success', exit_code: 0, duration_ms: performance.now() - started,
      summary: 'Synthetic fixture complete; no files read or changed', files: [{ path, ...(operation === 'read' ? {} : { action: 'update', additions: 1, deletions: 1 }) }] },
      content: operation === 'read' ? { previews: [{ path, text: 'synthetic preview\n', truncated: false }] }
        : { diffs: [{ path, format: 'unified', text: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old synthetic value\n+new synthetic value\n`, truncated: false }] } });
    process.stdout.write(JSON.stringify({ synthetic: true, operation, files_changed: false }) + '\n');
  } else {
    await emit('failed', { result: { status: 'error', exit_code: 1, duration_ms: performance.now() - started, summary: 'Not implemented; no files read or changed' },
      error: { code: 'not_implemented', message: 'This CLI is a placeholder' } });
    process.stderr.write(`${tool}: not_implemented (placeholder; no files read or changed)\n`); process.exitCode = 1;
  }
}

}
