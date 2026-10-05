import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, realpath } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { reportBatch, dashboard, loadPricing } from './report.ts';
import { modelCache } from './model-cache.ts';
import { parseSuite } from './config.ts';
import { copyWorkspace, writeJson, hashes, digest } from './artifacts.ts';
import type { TaskInput } from './task.ts';

const root = resolve(import.meta.dir, '../..');
const compose = ['compose', '--env-file', join(root, 'docker/.env'), '-f', join(root, 'docker/compose.yml')];
export async function runSuite(file: string, outputBase: string, local = false) {
  const suite = parseSuite(JSON.parse(await readFile(file, 'utf8')));
  if (local && suite.conditions.some(c => !c.fixture)) throw new Error('Local execution is only supported for the keyless fixture; use Docker for model tasks');
  let imageId: string | null = null, imageRevision: string | null = null;
  if (!local) {
    const config = JSON.parse(execFileSync('docker', [...compose, '--profile', 'tasks', 'config', '--format', 'json'], { encoding: 'utf8', stdio: 'pipe' })) as { services: { 'pi-agent': { image: string } } };
    const inspected = JSON.parse(execFileSync('docker', ['image', 'inspect', config.services['pi-agent'].image], { encoding: 'utf8', stdio: 'pipe' })) as { Id: string; Config: { Labels?: Record<string, string> } }[];
    imageId = inspected[0].Id;
    imageRevision = inspected[0].Config.Labels?.['org.opencontainers.image.revision'] ?? null;
    if (imageRevision === 'unknown') imageRevision = null;
  }
  const cache = local ? null : await modelCache(root);
  const batchId = `batch-${randomUUID()}`;
  const batchDir = join(resolve(outputBase), batchId); await mkdir(batchDir, { recursive: true, mode: 0o700 });
  const codeVersion = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const sourceHashes: Record<string, string> = {};
  for (const dir of ['runner', 'shared', 'pi-plugins', 'configs']) {
    for (const [path, hash] of Object.entries(await hashes(join(root, dir)))) sourceHashes[`${dir}/${path}`] = hash;
  }
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0;
  let phase = 'running';
  const records: { task_id: string; condition_id: string; replicate: number; run_id: string; status: string; manifest: string }[] = [];
  let cancelled = false;
  const onCancel = () => { cancelled = true; };
  process.on('SIGINT', onCancel); process.on('SIGTERM', onCancel);
  const save = () => writeJson(join(batchDir, 'manifest.json'), { version: 1, batch_id: batchId, suite_id: suite.id, code_version: codeVersion,
    suite_sha256: digest(JSON.stringify(suite)), source_hashes: sourceHashes, code_dirty: dirty, model_cache: cache ? { enabled: true, directory: cache.directory } : { enabled: false }, status: cancelled ? 'cancelled' : phase, tasks: records });
  await save();
  try {
    for (const condition of suite.conditions) for (let replicate = 1; replicate <= suite.repetitions; replicate++) {
      const experimentId = randomUUID();
      for (const task of suite.tasks) {
        if (cancelled) break;
        const runId = randomUUID(), dir = join(batchDir, condition.id, String(replicate), task.id);
        const workspace = join(dir, 'workspace'), output = join(dir, 'output');
        const source = await realpath(resolve(dirname(file), task.repo));
        if (resolve(outputBase).startsWith(source + '/') || resolve(outputBase) === source) throw new Error('Artifact directory must be outside the task source repository');
        await copyWorkspace(source, workspace); await mkdir(output, { recursive: true, mode: 0o700 });
        const initialHashes = await hashes(workspace);
        const input: TaskInput = { task, condition, runId, metadata: {
          experiment_id: experimentId, experiment_name: `${suite.id}/${condition.id}/r${replicate}/${batchId.slice(-8)}`,
          dataset_id: suite.id, task_id: task.id, batch_id: batchId, condition_id: condition.id, replicate,
          model_cache_enabled: cache !== null, model_cache_policy: cache ? 'shared_huggingface_downloads' : 'isolated',
          code_version: local ? codeVersion : imageRevision, image_id: imageId, config_hash: digest(JSON.stringify(condition)), model: condition.model, provider: condition.provider,
          reasoning: condition.reasoning, threshold_tokens: condition.compaction.thresholdTokens,
          history_context_tokens: condition.compaction.historyContextTokens ?? 0,
          record_contents: condition.recordContents ?? false, export_contents: condition.exportContents ?? false,
          temperature_requested: condition.temperature ?? null, native_compaction: condition.nativeCompaction ?? false, compaction_enabled: condition.compaction.enabled, failure_policy: condition.compaction.failurePolicy,
          tools: condition.tools.join(','), timeout_seconds: condition.timeoutSeconds,
          file_tools_enabled: condition.fileTools?.enabled ?? false, file_tools_implementation: condition.fileTools?.enabled ? condition.fileTools.implementation : 'pi_builtin',
          file_tools_mode: condition.fileTools?.enabled ? condition.fileTools.mode : 'default',
          compaction_pipeline: JSON.stringify(condition.compaction.pipeline.map(b => ({
            type: b.type, provider: b.provider, model: b.model, reasoning: b.reasoning ?? 'provider-default',
            maxOutputTokens: b.maxOutputTokens, timeoutMs: b.timeoutMs,
            prompt_sha256: digest(typeof b.systemPrompt === 'string' ? b.systemPrompt : ''),
          }))),
        } };
        const name = `pi-task-${runId}`;
        const args = local ? [join(root, 'runner/src/task.ts')] : [...compose, 'run', '--rm', '--no-deps', '-T', '--name', name,
          '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
          ...(cache?.args ?? []),
          '--volume', `${workspace}:/workspace`, '--volume', `${output}:/output`, 'pi-agent'];
        const child = spawn(local ? 'bun' : 'docker', args, { cwd: root,
          env: { ...process.env, ...(imageId ? { PI_IMAGE: imageId } : {}), PI_TASK_WORKSPACE: workspace, PI_TASK_OUTPUT_DIR: output }, stdio: ['pipe', 'pipe', 'pipe'] });
        let logBytes = 0; child.stdout.on('data', (b: Buffer) => { logBytes += b.length; }); child.stderr.on('data', (b: Buffer) => { logBytes += b.length; });
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(input));
        let forced = false;
        let hardStop: ReturnType<typeof setTimeout> | undefined;
        const stop = () => {
          forced = true;
          hardStop ??= setTimeout(() => { child.kill('SIGKILL'); }, 20000);
          if (local) child.kill('SIGTERM');
          else {
            const stopProcess = spawn('docker', ['stop', '--time', '15', name], { stdio: 'ignore' });
            stopProcess.on('error', () => { child.kill('SIGTERM'); });
          }
        };
        process.once('SIGINT', stop); process.once('SIGTERM', stop);
        const watchdog = setTimeout(stop, (condition.timeoutSeconds + 45) * 1000);
        const code = await new Promise<number | null>(resolve => { child.on('error', () => resolve(-1)); child.on('exit', resolve); });
        clearTimeout(watchdog); clearTimeout(hardStop); process.off('SIGINT', stop); process.off('SIGTERM', stop);
        let taskManifest: { status: string; [key: string]: unknown };
        try { taskManifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')) as typeof taskManifest; }
        catch { taskManifest = { version: 1, run_id: runId, metadata: input.metadata, status: cancelled ? 'cancelled' : forced ? 'timed_out' : 'container_failed', telemetry_status: 'incomplete', evaluation: null }; }
        if (taskManifest.status === 'running') taskManifest.status = cancelled ? 'cancelled' : forced ? 'timed_out' : 'container_failed';
        await writeJson(join(output, 'manifest.json'), { ...taskManifest, container_exit_code: code, container_image_id: imageId,
          isolated_container: !local, process_output_bytes: logBytes, workspace_before: initialHashes, workspace_after: await hashes(workspace) });
        records.push({ task_id: task.id, condition_id: condition.id, replicate, run_id: runId, status: taskManifest.status, manifest: join(condition.id, String(replicate), task.id, 'output/manifest.json') });
        await save(); console.log(`${condition.id} r${replicate} ${task.id}: ${taskManifest.status}`);
      }
    }
    phase = records.some(r => r.status !== 'completed') ? 'failed' : 'finished';
  } catch (error) { phase = 'failed'; throw error; }
  finally {
    process.off('SIGINT', onCancel); process.off('SIGTERM', onCancel); await save();
    try {
      const pricing = await loadPricing(process.env.PI_REPORT_PRICING);
      await reportBatch(batchDir, { pricing, publish: !local && process.env.PI_REPORT_PUBLISH !== '0', dashboard: !local && process.env.PI_REPORT_PUBLISH !== '0' });
      await dashboard(resolve(outputBase));
      console.log(`Report: ${join(batchDir, 'report.html')}`);
    } catch { await writeJson(join(batchDir, 'report-error.json'), { status: 'failed', message: 'Report generation failed; rerun experiments:report after inspecting the artifacts.' }); }
  }
  return { batchDir, records, cancelled };
}
if (import.meta.main) {
  try {
    const file = process.argv[2]; if (!file) throw new Error('Usage: bun runner/src/suite.ts suite.json [--local]');
    const result = await runSuite(resolve(file), process.env.PI_EXPERIMENT_OUTPUT ?? join(root, 'artifacts/experiments'), process.argv.includes('--local'));
    console.log(`Artifacts: ${result.batchDir}`);
    if (result.cancelled || result.records.some(r => r.status !== 'completed')) process.exitCode = 1;
  } catch (error) { console.error(error instanceof Error ? error.message.split('\n')[0] : 'Suite failed'); process.exitCode = 1; }
}
