import { test, expect } from 'bun:test';
import sampling from '../src/sampling.ts';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { parseSuite } from '../src/config.ts';
import { readFileSync } from 'node:fs';

test('sampling hook explicitly sends zero and leaves unset runs unchanged', () => {
  const original = process.env.PI_EXPERIMENT_TEMPERATURE;
  try {
    for (const setting of ['', '0', '0.7']) {
      process.env.PI_EXPERIMENT_TEMPERATURE = setting;
      let handler: ((event: { payload: unknown }) => unknown) | undefined;
      const pi = { on: (name: string, callback: typeof handler) => { expect(name).toBe('before_provider_request'); handler = callback; } } as unknown as ExtensionAPI;
      sampling(pi);
      if (!setting) expect(handler).toBeUndefined();
      else {
        const payload = { model: 'moonshotai/kimi-k3', reasoning: { effort: 'max' }, temperature: 1 };
        expect(handler?.({ payload })).toEqual({ ...payload, temperature: Number(setting) });
        expect(payload.temperature).toBe(1);
      }
    }
  } finally {
    if (original === undefined) delete process.env.PI_EXPERIMENT_TEMPERATURE;
    else process.env.PI_EXPERIMENT_TEMPERATURE = original;
  }
});

test('experiment configs validate temperatures for main and auxiliary independently', () => {
  const suite = JSON.parse(readFileSync('configs/experiments/swebench-live-falcon-max-pair.json', 'utf8')) as ReturnType<typeof parseSuite>;
  expect(parseSuite(suite).conditions[0].temperature).toBe(0);
  expect(parseSuite(suite).conditions[0].compaction.pipeline.filter(b => b.type === 'llm')[0].temperature).toBeNull();
  for (const value of [-1, 3, NaN]) {
    const main = structuredClone(suite); main.conditions[0].temperature = value;
    expect(() => parseSuite(main)).toThrow('Invalid temperature');
    const auxiliary = structuredClone(suite); auxiliary.conditions[0].compaction.pipeline.filter(b => b.type === 'llm')[0].temperature = value;
    expect(() => parseSuite(auxiliary)).toThrow('Invalid llm.temperature');
  }
});

test('explicit null preserves provider sampling defaults for main and auxiliary calls', () => {
  const suite = JSON.parse(readFileSync('configs/experiments/openrouter-hello.json', 'utf8')) as ReturnType<typeof parseSuite>;
  suite.conditions[0].temperature = null;
  const parsed = parseSuite(suite);
  expect(parsed.conditions[0].temperature).toBeNull();
  expect(parsed.conditions[0].compaction.pipeline.find(b => b.type === 'llm')?.temperature).toBeNull();
});

test('all experiments default omitted sampling to zero while honoring explicit overrides', () => {
  const suite = JSON.parse(readFileSync('configs/experiments/swebench-live-falcon-max-pair.json', 'utf8')) as ReturnType<typeof parseSuite>;
  for (const c of suite.conditions) {
    delete c.temperature;
    for (const block of c.compaction.pipeline) delete block.temperature;
  }
  const defaults = parseSuite(suite);
  for (const c of defaults.conditions) {
    expect(c.temperature).toBe(0);
    for (const block of c.compaction.pipeline) expect(block.temperature).toBe(block.type === 'llm' ? 0 : undefined);
  }
  expect(suite.conditions[0].temperature).toBeUndefined();
  suite.conditions[0].temperature = 0.4;
  suite.conditions[0].compaction.pipeline.filter(b => b.type === 'llm')[0].temperature = 0.2;
  expect(parseSuite(suite).conditions[0].temperature).toBe(0.4);
  expect(parseSuite(suite).conditions[0].compaction.pipeline.filter(b => b.type === 'llm')[0].temperature).toBe(0.2);
});
