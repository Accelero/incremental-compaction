import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

/** Explicit experiment sampling, independent of compaction and telemetry. */
export function withTemperature(payload: unknown, temperature: number): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected provider request object');
  return { ...payload, temperature };
}
export default function sampling(pi: ExtensionAPI) {
  const setting = process.env.PI_EXPERIMENT_TEMPERATURE;
  if (setting === undefined || setting === '') return;
  const temperature = Number(setting);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error('Invalid experiment temperature');
  pi.on('before_provider_request', event => withTemperature(event.payload, temperature));
}
