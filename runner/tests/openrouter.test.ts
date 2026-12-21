import { test, expect } from 'bun:test';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setupOpenRouter } from '../src/openrouter.ts';
import { parseSuite } from '../src/config.ts';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import { streamSimple as streamCodex } from '@earendil-works/pi-ai/api/openai-codex-responses';
import type { Model, ThinkingLevel } from '@earendil-works/pi-ai';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';

test('OpenRouter setup preserves secrets and unrelated models and is repeatable', async () => {
  const dir = await mkdtemp('/tmp/pi-openrouter-test-');
  try {
    await setupOpenRouter(dir);
    const path = join(dir, '.secrets/pi/models.json');
    const config = JSON.parse(await readFile(path, 'utf8')) as { providers: Record<string, unknown> };
    expect(config.providers['openai-codex']).toMatchObject({ models: [
      { id: 'gpt-6-luna', api: 'openai-codex-responses' },
      { id: 'gpt-6.1-sol', api: 'openai-codex-responses' },
    ] });
    expect((config.providers.openrouter as { models: { id: string }[] }).models.map(m => m.id)).toContain('moonshotai/kimi-k3');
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
    expect(suite.conditions.every(c => c.provider === 'openrouter' && c.model === 'moonshotai/kimi-k3')).toBe(true);
    for (const condition of suite.conditions) {
      expect(condition.compaction.pipeline.find(b => b.type === 'llm')).toMatchObject({ provider: 'openai-codex', model: 'gpt-6-luna', reasoning: 'low' });
    }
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

test('Codex Luna reasoning off sends an explicit none effort on the Codex route', async () => {
  const definition = JSON.parse(await readFile('configs/experiments/codex-models.json', 'utf8')) as Model<'openai-codex-responses'>;
  const model = { ...definition, provider: 'openai-codex' };
  const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } })).toString('base64url');
  let payload: unknown;
  await streamCodex(model, normalizeContext({ messages: [{ role: 'user', content: 'Summarize.', timestamp: 0 }] }), {
    apiKey: `fixture.${claims}.fixture`, reasoning: 'off' as ThinkingLevel, maxTokens: 128,
    onPayload: value => { payload = value; throw new Error('Stop before network request'); },
  }).result();
  expect(payload).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'none' } });
  expect(payload).not.toHaveProperty('temperature');
});

test('Codex Sol subscription requests preserve low reasoning and native sampling', async () => {
  const definition = JSON.parse(await readFile('configs/experiments/codex-sol-models.json', 'utf8')) as Model<'openai-codex-responses'>;
  const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } })).toString('base64url');
  let payload: unknown;
  await streamCodex({ ...definition, id: 'gpt-6.2-sol', provider: 'openai-codex' }, normalizeContext({ systemPrompt: 'Reusable instructions.', messages: [{ role: 'user', content: 'Reply OK.', timestamp: 0 }] }), {
    apiKey: `fixture.${claims}.fixture`, reasoning: 'low',
    onPayload: value => { payload = value; throw new Error('Stop before network request'); },
  }).result();
  expect(payload).toMatchObject({ model: 'gpt-6.2-sol', reasoning: { effort: 'low' } });
  expect(payload).not.toHaveProperty('temperature');
  expect(payload).not.toHaveProperty('instructions');
  expect(payload).toHaveProperty('input.0.role', 'developer');
});
