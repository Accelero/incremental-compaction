import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, copyFile, readdir, appendFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEventBus, VERSION } from '@earendil-works/pi-coding-agent';
import { TelemetryCore } from '../../pi-plugins/telemetry-core/src/core.ts';
import { JsonlSink } from '../../pi-plugins/telemetry-core/src/sinks.ts';
import { OtelExporter } from '../../pi-plugins/telemetry-core/src/otel.ts';
import { createTelemetryProducer, TELEMETRY_CHANNEL, type JsonObject, type CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { projectEvent } from '../../shared/otel/pi-langfuse.ts';
import { parseSuite, type Task, type Condition } from './config.ts';
import { writeJson, sanitize, hashes, digest } from './artifacts.ts';

export interface TaskInput { task: Task; condition: Condition; runId: string; metadata: JsonObject }
export async function executeTask(input: TaskInput, workspace: string, output: string) {
  input.condition = parseSuite({ version: 1, id: 'task', repetitions: 1, tasks: [input.task], conditions: [input.condition] }).conditions[0];
  await mkdir(output, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp('/tmp/pi-task-');
  const agent = join(temp, 'agent'); await mkdir(agent);
  const credentialDir = process.env.PI_CREDENTIAL_DIR;
  const secrets = Object.entries(process.env).flatMap(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD|HEADERS/i.test(key) && value ? [value] : []);
  if (credentialDir && !input.condition.fixture) for (const name of ['auth.json', 'models-store.json', 'models.json']) {
    try {
      await copyFile(join(credentialDir, name), join(agent, name));
      if (name === 'auth.json') {
        const auth = JSON.parse(await readFile(join(agent, name), 'utf8')) as Record<string, Record<string, unknown>>;
        for (const entry of Object.values(auth)) for (const key of ['access', 'refresh', 'key']) if (typeof entry[key] === 'string') secrets.push(entry[key]);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  await writeJson(join(agent, 'settings.json'), { compaction: { enabled: input.condition.nativeCompaction ?? false }, retry: { enabled: false } });
  await writeJson(join(temp, 'compaction.json'), input.condition.compaction);
  if (input.condition.fileTools) await writeJson(join(temp, 'file-tools.json'), input.condition.fileTools);
  const root = resolve(import.meta.dir, '../..');
  const runtimeHashes: Record<string, string> = {};
  for (const dir of ['runner', 'shared', 'pi-plugins']) for (const [name, hash] of Object.entries(await hashes(join(root, dir)))) runtimeHashes[`${dir}/${name}`] = hash;
  input.metadata = { ...input.metadata, runtime_code_hash: digest(JSON.stringify(runtimeHashes)),
    file_tools_mode: input.condition.fileTools?.enabled ? input.condition.fileTools.mode : "default",
    file_tools_enabled: input.condition.fileTools?.enabled ?? false, file_tools_implementation: input.condition.fileTools?.enabled ? input.condition.fileTools.implementation : 'pi_builtin' };
  await writeJson(join(temp, 'metadata.json'), input.metadata);
  await writeJson(join(temp, 'redaction-values.json'), secrets);
  const startedAt = new Date().toISOString();
  await writeJson(join(output, 'manifest.json'), { version: 1, run_id: input.runId, status: 'running', started_at: startedAt });
  const headers = JSON.parse(process.env.PI_TELEMETRY_OTEL_HEADERS ?? '{}') as Record<string, string>;
  const exporter = process.env.PI_TELEMETRY_OTEL_ENDPOINT ? new OtelExporter({ endpoint: process.env.PI_TELEMETRY_OTEL_ENDPOINT, headers, project: projectEvent }) : undefined;
  const recordingId = randomUUID();
  const core = new TelemetryCore({ sessionId: input.runId, runId: input.runId, recordingId, metadata: input.metadata,
    sink: new JsonlSink(join(output, `runner.${recordingId}.jsonl`), true), redaction: { values: secrets }, afterWrite: event => exporter?.enqueue(event) });
  const bus = createEventBus(); bus.on(TELEMETRY_CHANNEL, value => core.record(value));
  const producer = createTelemetryProducer(bus, 'benchmark-runner');
  const promptHash = digest(JSON.stringify(input.task.prompts));
  producer.emit({ event_type: 'task.started', payload: { prompt_sha256: promptHash, started_at: startedAt } });
  const args = ['--offline', '--no-extensions', '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-themes',
    ...(input.condition.tools.length ? ['--tools', input.condition.tools.join(',')] : ['--no-tools']),
    ...(typeof input.condition.temperature === 'number' ? ['-e', join(root, 'runner/src/sampling.ts')] : []),
    ...['telemetry-core', 'pi-telemetry', 'incremental-compaction'].flatMap(p => ['-e', join(root, 'pi-plugins', p, 'index.ts')]),
    ...(input.condition.fileTools ? ['-e', join(root, 'pi-plugins/shell-file-tools/index.ts'), '--shell-file-tools-config', join(temp, 'file-tools.json')] : []),
    ...(input.condition.fixture ? ['-e', join(root, 'runner/fixtures/provider.ts')] : []),
    '--provider', input.condition.provider, '--model', input.condition.model, '--thinking', input.condition.reasoning,
    '--session-dir', join(temp, 'sessions'), '--telemetry-dir', join(output, 'telemetry'), '--telemetry-run-id', input.runId,
    '--telemetry-fsync', '--incremental-compaction-config', join(temp, 'compaction.json'), '--mode', 'rpc'];
  let status = 'failed', exitCode: number | null = null, modelErrors = 0, mainCalls = 0, malformedLines = 0;
  let timedOut = false, interrupted = false;
  let io = Promise.resolve();
  let stderrBytes = 0; const healthCodes = new Set<string>();
  let notifySettled: (() => void) | undefined;
  const child = spawn(process.env.PI_BIN ?? join(root, 'node_modules/.bin/pi'), args, { cwd: workspace, detached: true,
    env: { ...process.env, HOME: process.env.PI_TASK_HOME ?? temp, PI_CODING_AGENT_DIR: agent, PI_TELEMETRY_DISABLED: '0',
      PI_EXPERIMENT_TEMPERATURE: typeof input.condition.temperature === 'number' ? String(input.condition.temperature) : '',
      PI_TELEMETRY_METADATA_FILE: join(temp, 'metadata.json'),
      PI_TELEMETRY_REDACT_VALUES_FILE: join(temp, 'redaction-values.json'),
      PI_TELEMETRY_RECORD_CONTENTS: input.condition.recordContents ? '1' : '0',
      PI_TELEMETRY_EXPORT_CONTENTS: input.condition.exportContents ? '1' : '0', PI_TELEMETRY_OTEL_PROJECTION: join(root, 'shared/otel/pi-langfuse.ts') },
    stdio: ['pipe', 'pipe', 'pipe'] });
  const exit = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(-1)); child.once('exit', code => resolve(code));
  });
  child.stdin.on('error', () => { /* exit path reports process failure */ });
  const stop = (signal: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, signal); } catch { /* already exited */ } };
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => { interrupted = true; stop('SIGTERM'); killTimer ??= setTimeout(() => stop('SIGKILL'), 5000); };
  process.once('SIGTERM', cancel); process.once('SIGINT', cancel);
  const watchdog = setTimeout(() => { timedOut = true; stop('SIGTERM'); killTimer ??= setTimeout(() => stop('SIGKILL'), 5000); }, input.condition.timeoutSeconds * 1000);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    try {
      const event = JSON.parse(line) as { type: string; message?: { role: string; stopReason: string } };
      if (event.type === 'message_end' && event.message?.role === 'assistant') {
        mainCalls++; if (['error', 'aborted'].includes(event.message.stopReason)) modelErrors++;
      }
      io = io.then(() => appendFile(join(output, 'pi.events.redacted.jsonl'), JSON.stringify(sanitize(event, secrets, input.condition.recordContents)) + '\n', { mode: 0o600 }));
      if (event.type === 'agent_settled') notifySettled?.();
    } catch { malformedLines++; }
  });
  child.stderr.on('data', (bytes: Buffer) => {
    const retained = bytes.subarray(0, Math.max(0, 65536 - stderrBytes));
    if (retained.length) io = io.then(() => appendFile(join(output, 'pi.stderr.redacted.jsonl'),
      JSON.stringify(sanitize({ errorMessage: retained.toString() }, secrets, input.condition.recordContents)) + '\n', { mode: 0o600 }));
    stderrBytes += bytes.length;
    for (const match of bytes.toString().matchAll(/\[telemetry-core\] ([a-z_]+)/g)) healthCodes.add(match[1]);
  });
  try {
    for (const prompt of input.task.prompts) {
      const done = new Promise<void>(resolve => { notifySettled = resolve; });
      child.stdin.write(JSON.stringify({ type: 'prompt', id: randomUUID(), message: prompt }) + '\n');
      await Promise.race([done, exit.then(() => { throw new Error('Pi exited before agent settled'); })]);
      if (modelErrors) break;
    }
    child.stdin.end(); exitCode = await exit;
    status = exitCode === 0 && !modelErrors && mainCalls > 0 ? 'completed' : 'failed';
  } catch { stop('SIGTERM'); killTimer ??= setTimeout(() => stop('SIGKILL'), 5000); exitCode = await exit; }
  finally {
    clearTimeout(watchdog); clearTimeout(killTimer); process.off('SIGTERM', cancel); process.off('SIGINT', cancel); lines.close();
    if (timedOut) status = 'timed_out'; else if (interrupted) status = 'cancelled';
    await io;
    // Copy only redacted session evidence out of the transient Pi home.
    const sessions = await readdir(join(temp, 'sessions'), { recursive: true }).catch(() => [] as string[]);
    for (const name of sessions.filter(n => n.endsWith('.jsonl'))) {
      const rows = (await readFile(join(temp, 'sessions', name), 'utf8')).trim().split('\n').map(line => sanitize(JSON.parse(line), secrets, input.condition.recordContents));
      await writeJson(join(output, 'sessions', `${digest(name).slice(0,16)}.json`), rows);
    }
    if (credentialDir && !input.condition.fixture) {
      // Preserve OAuth refreshes across sequential fresh containers; never copy credentials into artifacts.
      try { await copyFile(join(agent, 'auth.json'), join(credentialDir, 'auth.json')); } catch { /* may be an API-key-only or read-only credential mount */ }
    }
    const paths = await readdir(join(output, 'telemetry'), { recursive: true }).catch(() => [] as string[]);
    const events: CanonicalEvent[] = [];
    for (const path of paths.filter(p => p.endsWith('.jsonl'))) {
      for (const line of (await readFile(join(output, 'telemetry', path), 'utf8')).split('\n').filter(Boolean)) {
        try { events.push(JSON.parse(line) as CanonicalEvent); } catch { malformedLines++; }
      }
    }
    const completed = events.filter(e => ['model_call.completed', 'incremental.aux_call.completed'].includes(e.event_type));
    const completeUsage = completed.length > 0 && completed.every(e => e.payload?.usage_status === 'complete');
    const telemetryStatus = completeUsage && (!input.condition.compaction.enabled || input.condition.compaction.telemetry)
      && (!input.condition.fileTools?.enabled || input.condition.fileTools.telemetry)
      && !events.some(e => e.event_type === 'shell_file_tools.feedback_diagnostic' || e.event_type === 'tool_call.incomplete')
      && !malformedLines && !healthCodes.has('jsonl_write_failed') && !healthCodes.has('event_rejected')
      && events.filter(e => e.event_type === 'model_call.completed').length === mainCalls ? 'complete' : 'incomplete';
    producer.emit({ event_type: 'task.completed', payload: { status, started_at: startedAt, prompt_sha256: promptHash, evaluation: null,
      telemetry_status: telemetryStatus, main_calls: mainCalls, exit_code: exitCode } });
    core.flush(); await exporter?.flush();
    const manifest = { version: 1, run_id: input.runId, metadata: input.metadata, status, evaluation: null, telemetry_status: telemetryStatus,
      pi_session_id: events.find(e => e.source !== 'benchmark-runner')?.session_id ?? null,
      usage_validation_scope: 'pi_usage_fields', benchmark_eligible: null,
      started_at: startedAt, ended_at: new Date().toISOString(), exit_code: exitCode, main_calls: mainCalls,
      capsule_count: events.filter(e => e.event_type === 'incremental.capsule.created').length,
      export_status: healthCodes.has('otel_export_failed') || healthCodes.has('otel_queue_full') || healthCodes.has('otel_initialization_failed') || exporter?.health.failed || exporter?.health.dropped ? 'degraded' : exporter ? 'submitted' : 'disabled',
      runtime_source_hashes: runtimeHashes, runtime_versions: { pi: VERSION, bun: Bun.version, node: process.versions.node },
      runner_export: exporter?.health ?? null, stderr_bytes: stderrBytes, telemetry_diagnostics: [...healthCodes],
      condition: sanitize(input.condition, secrets), prompt_sha256: promptHash, artifacts: Object.fromEntries(Object.entries(await hashes(output)).filter(([name]) => name !== 'manifest.json')) };
    await writeJson(join(output, 'manifest.json'), manifest); await rm(temp, { recursive: true, force: true });
  }
  return status;
}
if (import.meta.main) {
  try {
    const input = JSON.parse(await Bun.stdin.text()) as TaskInput;
    const status = await executeTask(input, process.env.PI_TASK_WORKSPACE ?? '/workspace', process.env.PI_TASK_OUTPUT_DIR ?? '/output');
    console.log(JSON.stringify({ run_id: input.runId, status }));
    if (status !== 'completed') process.exitCode = 1;
  } catch { console.error('Task runner failed; inspect the task manifest or container status.'); process.exitCode = 1; }
}
