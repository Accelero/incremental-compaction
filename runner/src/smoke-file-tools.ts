import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseSuite } from './config.ts';
import { writeJson } from './artifacts.ts';
import type { TaskInput } from './task.ts';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';

const root = resolve(import.meta.dir, '../..');
const image = 'incremental-compaction-file-tools-smoke';
async function docker(args: string[], input?: TaskInput) {
  const child = spawn('docker', args, { cwd: root, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'] });
  if (input) { child.stdin?.on('error', () => {}); child.stdin?.end(JSON.stringify(input)); }
  const code = await new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
  if (code !== 0) throw new Error(`Docker smoke failed (exit ${code})`);
}
async function smoke() {
  if (process.argv.includes('--build')) await docker(['build', '-f', 'docker/pi/Dockerfile', '-t', image, '.']);
  const base = join(root, 'artifacts/file-tools-smoke'); await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'run-'));
  const suites = await Promise.all(['file-tools-smoke', 'file-tools-parity'].map(async name =>
    parseSuite(JSON.parse(await readFile(join(root, `configs/experiments/${name}.json`), 'utf8')) as unknown)));
  const manifests: string[] = [];
  for (const suite of suites) for (const condition of suite.conditions) {
    const workspace = join(dir, condition.id, 'workspace'), output = join(dir, condition.id, 'output');
    await mkdir(workspace, { recursive: true }); await mkdir(output, { recursive: true });
    await writeFile(join(workspace, 'README.txt'), 'unchanged fixture\n');
    const parity = condition.id.startsWith('native-');
    const task = suite.tasks[0];
    const input: TaskInput = { task, condition, runId: randomUUID(), metadata: { experiment_id: 'file-tools-smoke', task_id: task.id, condition_id: condition.id } };
    await writeJson(join(dir, condition.id, 'input.json'), input);
    await docker(['run', '--rm', '--network', 'none', '-i', '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      '--mount', `type=bind,src=${workspace},dst=/workspace`, '--mount', `type=bind,src=${output},dst=/output`, image], input);
    const manifestPath = join(output, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { status: string; telemetry_status: string };
    if (manifest.status !== 'completed' || manifest.telemetry_status !== 'complete') throw new Error('Incomplete task or telemetry');
    const events: CanonicalEvent[] = [];
    for (const file of (await readdir(join(output, 'telemetry'), { recursive: true })).filter(f => f.endsWith('.jsonl'))) {
      events.push(...(await readFile(join(output, 'telemetry', file), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as CanonicalEvent));
    }
    const tools = events.filter(e => e.event_type === 'tool_call.completed');
    if (parity) {
      const edits = tools.filter(e => e.payload?.tool_name === 'edit');
      if (edits.length !== 2 || edits.filter(e => e.payload?.is_error === true).length !== 1 || edits.some(e => e.payload?.implementation !== 'pi_builtin' || e.payload?.synthetic === true)) throw new Error('Real edit parity accounting failed');
      if (condition.fileTools?.enabled && (tools.length !== 5 || tools.filter(e => e.source === 'shell-file-tools').length !== 4)) throw new Error('Real CLI read/edit accounting failed');
      if (events.some(e => e.event_type === 'shell_file_tools.feedback_diagnostic')) throw new Error('Incomplete CLI feedback');
    } else if (condition.fileTools?.enabled) {
      if (tools.length !== 4 || tools.filter(e => e.source === 'shell-file-tools').length !== 3 || !tools.some(e => e.payload?.error_code === 'not_implemented')) throw new Error('CLI feedback accounting failed');
    } else if (tools.length !== 1 || tools[0].payload?.tool_name !== 'edit') throw new Error('Default tool accounting failed');
    if (await readFile(join(workspace, 'README.txt'), 'utf8') !== (parity ? 'changed fixture\n' : 'unchanged fixture\n')) throw new Error('Unexpected fixture file contents');
    manifests.push(manifestPath);
  }
  await writeJson(join(dir, 'smoke.json'), { status: 'passed', image, manifests });
  console.log(`File tools container smoke passed: ${dir}`);
}
if (import.meta.main) await smoke();
