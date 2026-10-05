import { expect, test } from 'bun:test';
import { sanitize } from '../src/artifacts.ts';

test('native evidence preserves opted-in content while removing credentials and known secrets', () => {
  const secret = 'fixture-private-value';
  const event = {
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: `Check the failing test ${secret}` },
    partial: { content: [{ type: 'thinking', thinking: `Inspect the file ${secret}` }] },
    args: { command: 'cat public-fixture.txt', password: 'another-private-value' },
    result: { content: [{ type: 'text', text: `Test failed ${secret}` }], headers: { Authorization: 'Basic fixture' } },
    authorization: 'Bearer fixture', apiKey: secret, environment: { PRIVATE: 'fixture' },
    errorMessage: 'HTTP 401 fixture', stack: 'private stack',
  };
  const enabled = sanitize(event, [secret], true);
  expect(enabled).toMatchObject({
    assistantMessageEvent: { delta: 'Check the failing test [REDACTED]' },
    partial: { content: [{ thinking: 'Inspect the file [REDACTED]' }] },
    args: { command: 'cat public-fixture.txt', password: '[REDACTED]' },
    result: { content: [{ text: 'Test failed [REDACTED]' }], headers: '[REDACTED]' },
    authorization: '[REDACTED]', apiKey: '[REDACTED]', environment: '[REDACTED]',
    errorMessage: '[REDACTED]', stack: '[REDACTED]',
  });
  expect(JSON.stringify(enabled)).not.toContain(secret);
  const disabled = sanitize(event, [secret]);
  expect(disabled).toMatchObject({ assistantMessageEvent: { delta: '[REDACTED]' }, partial: '[REDACTED]', args: '[REDACTED]', result: '[REDACTED]' });
  expect(sanitize(event, [secret], false)).toEqual(disabled);
  // Content opt-in applies to native evidence, not the manifest's configuration.
  expect(sanitize({ systemPrompt: 'private fixture prompt' })).toEqual({ systemPrompt: '[REDACTED]' });
});
