import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Add the model missing from Pi 0.86.1 without replacing other providers or secrets. */
export async function setupOpenRouter(directory: string) {
  const agent = join(directory, '.secrets/pi');
  await mkdir(agent, { recursive: true, mode: 0o700 });
  const path = join(agent, 'models.json');
  const readOptional = async (file: string) => readFile(file, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  const existing = await readOptional(path);
  const config = (existing ? JSON.parse(existing) : {}) as { providers?: Record<string, { models?: { id: string }[]; [key: string]: unknown }> };
  config.providers ??= {};
  const provider = config.providers.openrouter ??= {};
  provider.baseUrl ??= 'https://openrouter.ai/api/v1';
  provider.api ??= 'openai-completions';
  provider.apiKey ??= '$OPENROUTER_API_KEY';
  provider.models ??= [];
  for (const name of ['openrouter-models.json', 'kimi-models.json']) {
    const model = JSON.parse(await readFile(resolve(import.meta.dir, '../../configs/experiments', name), 'utf8')) as { id: string };
    if (!provider.models.some(m => m.id === model.id)) provider.models.push(model);
  }
  const codex = config.providers['openai-codex'] ??= {};
  codex.models ??= [];
  for (const name of ['codex-models.json', 'codex-sol-models.json']) {
    const model = JSON.parse(await readFile(resolve(import.meta.dir, '../../configs/experiments', name), 'utf8')) as { id: string };
    if (!codex.models.some(m => m.id === model.id)) codex.models.push(model);
  }
  await writeFile(path, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  await chmod(path, 0o600);
  const envPath = join(directory, '.secrets/provider.env');
  const env = await readOptional(envPath);
  if (!/^OPENROUTER_API_KEY=/m.test(env)) {
    await writeFile(envPath, env.trimEnd() + '\n# OpenRouter experiment credentials\nOPENROUTER_API_KEY=\n', { mode: 0o600 });
  }
  await chmod(envPath, 0o600);
}

if (import.meta.main) {
  await setupOpenRouter(resolve(import.meta.dir, '../../docker'));
  console.log('OpenRouter and Codex models configured; existing credentials were preserved. Set OPENROUTER_API_KEY for Kimi and import Pi OAuth credentials for Codex models.');
}
