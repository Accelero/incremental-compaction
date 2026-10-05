import { randomUUID, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants } from 'node:fs';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import lockfile from 'proper-lockfile';
import { createEditToolDefinition, createReadToolDefinition, detectSupportedImageMimeTypeFromFile, VERSION } from '@earendil-works/pi-coding-agent';
import { Check } from 'typebox/value';
import { sendFeedback } from './feedback.mjs';
import { runStub } from './stub.mjs';

const safe = value => [...String(value)].map(c => { const code = c.charCodeAt(0); return (code < 32 && ![9, 10].includes(code)) || code === 127 ? '?' : c; }).join('').slice(0, 4096);
const preview = (path, text, diff = false) => ({ path: safe(path), text: safe(text), ...(diff ? { format: 'unified' } : {}),
  truncated: safe(text) !== text, original_bytes: Buffer.byteLength(text) });
async function argumentsFor(operation, args) {
  if (args.length === 1 && args[0] !== '-') return JSON.parse(args[0]);
  if (args.length === 1 && args[0] === '-') {
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk.toString('utf8');
    return JSON.parse(input);
  }
  throw new Error(`${operation}: expected one JSON argument, or - to read JSON from stdin`);
}
function errorCode(error) {
  const message = String(error);
  if (/ENOENT/.test(message)) return 'file_not_found';
  if (/EACCES|EPERM/.test(message)) return 'file_access';
  if (/overlap/i.test(message)) return 'overlapping_edits';
  if (/multiple|occurrences/i.test(message)) return 'ambiguous_match';
  if (/Could not find/.test(message)) return 'match_not_found';
  if (/No changes/.test(message)) return 'no_change';
  return 'operation_failed';
}
export async function runNative(operation, args) {
  if (args.includes('--feedback-test') || process.env.PI_FILE_TOOLS_IMPLEMENTATION === 'stub') return runStub(operation, args);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`pi-file-${operation} JSON | pi-file-${operation} - < arguments.json\n${operation === 'edit'
      ? 'JSON: {"path":"file","edits":[{"oldText":"unique original text","newText":"replacement"}]}'
      : 'JSON: {"path":"file","offset":1,"limit":100} (offset/limit optional)'}\nPi ${VERSION} semantics. Text results on stdout; images are binary stdout. Errors on stderr, exit 1.\n--feedback-test emits synthetic integration feedback without accessing files.\nUnix JSON feedback is optional; these commands also work outside Pi.\n`);
    return;
  }
  let release, buffer, mime, input, tool, lockError;
  const controller = new AbortController();
  const abort = () => { controller.abort(); process.stdin.destroy(); };
  process.on('SIGTERM', abort); process.on('SIGINT', abort);
  const started = performance.now(), operationId = randomUUID();
  let sequence = 0;
  const emit = (phase, extra = {}) => sendFeedback({ version: 1, event_id: randomUUID(), operation_id: operationId,
    sequence: ++sequence, timestamp: new Date().toISOString(), tool: `pi-file-${operation}`, operation, phase,
    implementation: 'pi_builtin', implementation_version: VERSION, synthetic: false,
    presentation: { kind: operation, label: operation, summary: safe(`${operation} ${input?.path ?? '(invalid input)'}`) },
    input: { cwd: safe(process.cwd()), files: typeof input?.path === 'string' ? [{ path: safe(input.path) }] : [] }, ...extra });
  try {
    input = await argumentsFor(operation, args);
    tool = operation === 'edit' ? createEditToolDefinition(process.cwd(), { operations: {
      access: async path => {
        await access(path, constants.R_OK | constants.W_OK);
        // Serialize independent CLI processes, including calls outside Pi. Lock failures
        // remain operation errors; feedback delivery never owns execution state.
        const root = join(tmpdir(), `pi-file-edit-locks-${process.getuid?.() ?? 'user'}`);
        await mkdir(root, { recursive: true, mode: 0o700 });
        const canonical = await realpath(path);
        const lockfilePath = join(root, createHash('sha256').update(canonical).digest('hex'));
        release = await lockfile.lock(path, { lockfilePath, retries: { retries: 100, minTimeout: 10, maxTimeout: 100 }, stale: 10000, onCompromised: error => { lockError = error; } });
      }, readFile, writeFile: (path, content) => { if (lockError) throw lockError; return writeFile(path, content, 'utf8'); },
    } }) : createReadToolDefinition(process.cwd(), { autoResizeImages: false, operations: {
      access: path => access(path, constants.R_OK),
      readFile: async path => { buffer = await readFile(path); return buffer; },
      detectImageMimeType: async path => { mime = await detectSupportedImageMimeTypeFromFile(path); return mime; },
    } });
    input = tool.prepareArguments ? await tool.prepareArguments(input) : input;
    await emit('started');
    if (!Check(tool.parameters, input)) throw new Error(`Invalid ${operation} arguments`);
    const result = await tool.execute(operationId, input, controller.signal);
    const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    const path = safe(input.path), patch = result.details?.patch;
    const body = patch?.slice(patch.indexOf('@@')).split('\n');
    const additions = body?.filter(line => line.startsWith('+')).length;
    const deletions = body?.filter(line => line.startsWith('-')).length;
    await emit('completed', { result: { status: 'success', exit_code: 0, duration_ms: performance.now() - started,
      summary: operation === 'edit' ? safe(text) : `Read ${path}`, files: [{ path, ...(operation === 'edit' ? { action: 'update', additions, deletions } : {}) }],
      ...(operation === 'read' && buffer ? { bytes_read: buffer.length } : {}) },
      ...(!mime ? { content: operation === 'edit' ? { diffs: [preview(path, patch, true)] } : { previews: [preview(path, text)] } } : {}) });
    process.stdout.write(operation === 'read' && mime ? buffer : text);
  } catch (error) {
    await emit('failed', { result: { status: controller.signal.aborted ? 'cancelled' : 'error', exit_code: 1, duration_ms: performance.now() - started,
      summary: `${operation} failed` }, error: { code: controller.signal.aborted ? 'cancelled' : errorCode(error), message: `Pi ${operation} operation failed` } });
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1;
  } finally {
    if (release) await release().catch(() => {});
    process.off('SIGTERM', abort); process.off('SIGINT', abort);
  }
}
