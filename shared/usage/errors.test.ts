import { test, expect } from 'bun:test';
import { describeProviderError } from './errors.ts';
import { sanitize } from '../../runner/src/artifacts.ts';

test('provider errors preserve status and safe category without copying private text', () => {
  const message = '402: {"message":"Insufficient credits", "prompt":"private prompt", "key":"private-key"}';
  const error = describeProviderError(message);
  expect(error).toMatchObject({ http_status: 402, category: 'payment_required', raw_message_redacted: true });
  expect(JSON.stringify(error)).not.toContain('private');
  expect(describeProviderError('HTTP 429 Too many requests')).toMatchObject({ http_status: 429, category: 'rate_limit' });
  expect(describeProviderError('503: private details')).toMatchObject({ http_status: 503, category: 'provider_unavailable' });
  expect(describeProviderError('private prompt mentions 402')).toMatchObject({ http_status: null, category: 'unknown' });
  expect(describeProviderError(undefined)).toMatchObject({ http_status: null, category: 'unknown' });
  const artifact = sanitize({ message: { errorMessage: message, content: 'private prompt' } });
  expect(artifact).toMatchObject({ message: { errorMessage: '[REDACTED]', content: '[REDACTED]', provider_error: error } });
  expect(JSON.stringify(artifact)).not.toContain('private');
});
