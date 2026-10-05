import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { parseSuite } from '../src/config.ts';

test.each(['freezegun', 'falcon', 'falcon-codex'])('real %s file-tool comparison varies only plugin selection and disables all compaction', async benchmark => {
  const suite = parseSuite(JSON.parse(await readFile(`configs/experiments/file-tools-${benchmark}.json`, 'utf8')));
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
    expect(condition).toMatchObject(benchmark === 'falcon-codex'
      ? { provider: 'openai-codex', model: 'gpt-6.1-sol', reasoning: 'low', temperature: null }
      : { provider: 'openrouter', model: 'moonshotai/kimi-k3', reasoning: 'low', temperature: 0 });
    expect(condition.compaction.pipeline.find(b => b.type === 'llm')).toMatchObject({ model: 'gpt-6-luna', reasoning: 'low' });
  }
  if (benchmark.startsWith('falcon')) {
    for (const path of ['falcon/asgi/app.py', 'falcon/_typing.py', 'tests/test_sinks.py', 'docs/api/routing.rst']) {
      expect(suite.tasks[0].prompts[0]).toContain(path);
    }
    expect(suite.tasks[0].prompts[0]).toContain('Do not artificially split edits');
    const original = parseSuite(JSON.parse(await readFile('configs/experiments/file-tools-falcon.json', 'utf8')));
    expect(suite.tasks).toEqual(original.tasks);
  }
});
