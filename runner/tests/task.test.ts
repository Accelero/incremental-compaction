import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTask, type TaskInput } from '../src/task.ts';
import { parseSuite } from '../src/config.ts';

test('hung or early-exiting Pi produces terminal manifests with unknown evaluation', async () => {
  const dir = await mkdtemp('/tmp/pi-task-timeout-');
  const suite = parseSuite(JSON.parse(await readFile('configs/experiments/smoke.json', 'utf8')));
  const old = process.env.PI_BIN;
  try {
    for (const mode of ['timeout', 'exit']) {
      const executable = join(dir, `pi-${mode}`);
      await writeFile(executable, '#!/usr/bin/env bun\n' + (mode === 'timeout' ? 'process.stdin.resume(); setInterval(()=>{},1000);' : 'process.exit(3);'), { mode: 0o700 });
      process.env.PI_BIN = executable;
      const workspace = join(dir, `workspace-${mode}`); await mkdir(workspace);
      const input: TaskInput = { task: suite.tasks[0], condition: { ...suite.conditions[0], timeoutSeconds: 1 }, runId: mode,
        metadata: { experiment_id: 'experiment', experiment_name: 'test', dataset_id: 'suite', task_id: mode } };
      const status = await executeTask(input, workspace, join(dir, `output-${mode}`));
      expect(status).toBe(mode === 'timeout' ? 'timed_out' : 'failed');
      const manifest = JSON.parse(await readFile(join(dir, `output-${mode}/manifest.json`), 'utf8')) as { status: string; telemetry_status: string; evaluation: unknown };
      expect(manifest.status).toBe(status); expect(manifest.telemetry_status).toBe('incomplete'); expect(manifest.evaluation).toBeNull();
    }
  } finally {
    if (old === undefined) delete process.env.PI_BIN; else process.env.PI_BIN = old;
    await rm(dir, { recursive: true, force: true });
  }
}, 10000);
