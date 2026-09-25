import { test, expect } from 'bun:test';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setupOpenRouter } from '../src/openrouter.ts';
import { parseSuite } from '../src/config.ts';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import type { Model, ThinkingLevel } from '@earendil-works/pi-ai';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';

test('OpenRouter setup preserves secrets and unrelated models and is repeatable', async () => {
  const dir = await mkdtemp('/tmp/pi-openrouter-test-');
  try {
    await setupOpenRouter(dir);
    const path = join(dir, '.secrets/pi/models.json');
    const config = JSON.parse(await readFile(path, 'utf8')) as { providers: Record<string, unknown> };
    config.providers.other = { models: [{ id: 'keep-me' }] };
    await writeFile(path, JSON.stringify(config));
    const envPath = join(dir, '.secrets/provider.env');
    await writeFile(envPath, 'OPENROUTER_API_KEY=test-only-key\nOTHER_KEY=keep-me\n');
    await setupOpenRouter(dir);
    await setupOpenRouter(dir);
    expect(JSON.parse(await readFile(path, 'utf8')) as unknown).toEqual(config);
    expect(await readFile(envPath, 'utf8')).toBe('OPENROUTER_API_KEY=test-only-key\nOTHER_KEY=keep-me\n');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(envPath)).mode & 0o777).toBe(0o600);
    const suite = parseSuite(JSON.parse(await readFile('configs/experiments/openrouter.json', 'utf8')));
    expect(suite.conditions.map(c => c.compaction.enabled)).toEqual([false, true]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Luna reasoning off sends an explicit none effort to OpenRouter', async () => {
  const definition = JSON.parse(await readFile('configs/experiments/openrouter-models.json', 'utf8')) as Model<'openai-completions'>;
  const model = { ...definition, provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' };
  let payload: unknown;
  await streamSimple(model, normalizeContext({ messages: [{ role: 'user', content: 'Summarize.', timestamp: 0 }] }), {
    // Match the extension's config-to-Pi boundary: Pi handles off at runtime.
    apiKey: 'fixture-only', reasoning: 'off' as ThinkingLevel, maxTokens: 256, temperature: 0,
    onPayload: value => { payload = value; throw new Error('Stop before network request'); },
  }).result();
  expect(payload).toMatchObject({ model: 'openai/gpt-6-luna', temperature: 0, reasoning: { effort: 'none' } });
});
