import { spawn, execFileSync } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { langfuseConfig } from './langfuse.ts';
import { setup } from './setup.ts';
import { runSuite } from './suite.ts';
import { verifyBatch } from './verify-langfuse.ts';
const root = resolve(import.meta.dir, '../..');
const compose = ['compose', '--env-file', join(root, 'docker/.env'), '-f', join(root, 'docker/compose.yml')];
async function docker(args: string[]) {
  const child = spawn('docker', args, { cwd: root, stdio: 'inherit', env: { ...process.env,
    SOURCE_REVISION: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() } });
  const code = await new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
  if (code !== 0) throw new Error('Docker command failed');
}
try {
  await docker(['version', '--format', '{{.Server.Version}}']);
  try { await access(join(root, 'docker/.env')); } catch { await setup(join(root, 'docker')); }
  console.log('Building the Pi image and starting persistent Langfuse services...');
  await docker([...compose, 'build', 'pi-agent']);
  await docker([...compose, 'up', '-d', '--wait', '--wait-timeout', '300']);
  const result = await runSuite(join(root, 'configs/experiments/smoke.json'), join(root, 'artifacts/experiments'));
  if (result.records.some(r => r.status !== 'completed')) throw new Error(`Task failure; inspect ${result.batchDir}`);
  const config = await langfuseConfig();
  console.log('Checking task traces and experiment items in Langfuse (ingestion is asynchronous)...');
  await verifyBatch(result.batchDir, config.url, config.headers, Number(process.env.LANGFUSE_VERIFY_TIMEOUT_MS ?? 120000));
  for (const record of result.records) {
    const manifest = JSON.parse(await readFile(join(result.batchDir, record.manifest), 'utf8')) as { isolated_container: boolean; workspace_before: Record<string, string>; capsule_count: number; telemetry_status: string };
    if (!manifest.isolated_container || manifest.workspace_before['result.txt'] || manifest.telemetry_status !== 'complete') throw new Error('Isolation/telemetry smoke check failed');
    if (record.task_id === 'compact-notes' && manifest.capsule_count !== (record.condition_id === 'incremental' ? 2 : 0)) throw new Error('Compaction smoke check failed');
  }
  console.log(`Docker smoke passed. Langfuse: ${config.url}. Evidence: ${result.batchDir}`);
} catch (error) { console.error(error instanceof Error ? error.message : 'Docker smoke failed'); process.exitCode = 1; }
