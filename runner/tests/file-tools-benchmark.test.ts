import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { parseSuite } from '../src/config.ts';

test('real file-tool comparison varies only plugin selection and disables all compaction', async () => {
  const suite = parseSuite(JSON.parse(await readFile('configs/experiments/file-tools-freezegun.json', 'utf8')));
  expect(suite.tasks).toHaveLength(1);
  expect(suite.repetitions).toBe(1);
  const [native, cli] = suite.conditions;
  expect(suite.conditions).toHaveLength(2);
  expect(native.fileTools).toBeUndefined();
  expect(cli.fileTools).toMatchObject({ enabled: true, implementation: 'pi_builtin', telemetry: true });
  expect({ ...native, id: undefined, fileTools: undefined }).toEqual({ ...cli, id: undefined, fileTools: undefined });
  for (const condition of suite.conditions) {
    expect(condition.compaction.enabled).toBe(false);
    expect(condition.nativeCompaction).toBe(false);
    expect(condition.fixture).not.toBe(true);
    expect(condition.exportContents).toBe(false);
    expect(condition).toMatchObject({ provider: 'openrouter', model: 'moonshotai/kimi-k3', reasoning: 'low', temperature: 0 });
    expect(condition.compaction.pipeline.find(b => b.type === 'llm')).toMatchObject({ model: 'gpt-6-luna', reasoning: 'low' });
  }
});
