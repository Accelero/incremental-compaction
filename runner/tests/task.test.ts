import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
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

test('timeout retains opted-in unfinished stream and session content with secret redaction, without exporting it', async () => {
  const dir = await mkdtemp('/tmp/pi-task-stream-');
  const suite = parseSuite(JSON.parse(await readFile('configs/experiments/smoke.json', 'utf8')));
  const oldBin = process.env.PI_BIN, oldSecret = process.env.PI_STREAM_TEST_SECRET;
  const secret = 'fixture-stream-private-value';
  process.env.PI_STREAM_TEST_SECRET = secret;
  try {
    const executable = join(dir, 'pi-stream');
    await writeFile(executable, `#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const secret = process.env.PI_STREAM_TEST_SECRET;
console.error('stderr diagnostic ' + secret);
const sessions = process.argv[process.argv.indexOf('--session-dir') + 1];
mkdirSync(sessions, { recursive: true });
writeFileSync(join(sessions, 'fixture.jsonl'), JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'session reasoning ' + secret }], apiKey: secret } }) + '\\n');
console.log(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'unfinished reasoning ' + secret }, authorization: 'Bearer fixture' }));
console.log(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'unfinished response ' + secret } }));
process.stdin.resume();
setInterval(() => {}, 1000);
`, { mode: 0o700 });
    process.env.PI_BIN = executable;
    for (const recordContents of [false, true]) {
      const workspace = join(dir, `workspace-${recordContents}`), output = join(dir, `output-${recordContents}`);
      await mkdir(workspace);
      const input: TaskInput = { task: suite.tasks[0], condition: { ...suite.conditions[0], timeoutSeconds: 1, recordContents, exportContents: false },
        runId: `stream-${recordContents}`, metadata: { task_id: 'stream' } };
      expect(await executeTask(input, workspace, output)).toBe('timed_out');
      const stream = await readFile(join(output, 'pi.events.redacted.jsonl'), 'utf8');
      const events = stream.trim().split('\n').map(line => JSON.parse(line) as { assistantMessageEvent: { delta: string }; authorization?: string });
      expect(events[0].assistantMessageEvent.delta).toBe(recordContents ? 'unfinished reasoning [REDACTED]' : '[REDACTED]');
      expect(events[1].assistantMessageEvent.delta).toBe(recordContents ? 'unfinished response [REDACTED]' : '[REDACTED]');
      expect(events[0].authorization).toBe('[REDACTED]');
      expect(stream).not.toContain(secret);
      const stderr = await readFile(join(output, 'pi.stderr.redacted.jsonl'), 'utf8');
      expect(stderr).not.toContain(secret);
      expect((JSON.parse(stderr.trim()) as { errorMessage: string }).errorMessage).toBe('[REDACTED]');
      const sessionFiles = await readdir(join(output, 'sessions'));
      const session = await readFile(join(output, 'sessions', sessionFiles[0]), 'utf8');
      expect(session.includes('session reasoning [REDACTED]')).toBe(recordContents);
      expect(session).not.toContain(secret);
      const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')) as { condition: { exportContents: boolean; compaction: { pipeline: { systemPrompt?: string }[] } } };
      expect(manifest.condition.exportContents).toBe(false);
      expect(manifest.condition.compaction.pipeline.find(b => b.systemPrompt)?.systemPrompt).toBe('[REDACTED]');
      const controllerLogs = (await readdir(output)).filter(name => name.startsWith('runner.') && name.endsWith('.jsonl'));
      for (const log of controllerLogs) expect(await readFile(join(output, log), 'utf8')).not.toContain('unfinished reasoning');
    }
  } finally {
    if (oldBin === undefined) delete process.env.PI_BIN; else process.env.PI_BIN = oldBin;
    if (oldSecret === undefined) delete process.env.PI_STREAM_TEST_SECRET; else process.env.PI_STREAM_TEST_SECRET = oldSecret;
    await rm(dir, { recursive: true, force: true });
  }
}, 10000);
