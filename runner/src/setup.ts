import { randomBytes } from 'node:crypto';
import { mkdir, writeFile, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { importAuth } from './auth.ts';
import { writeJson } from './artifacts.ts';
export async function setup(directory: string, piAgent?: string) {
  const envPath = join(directory, '.env');
  try { await access(envPath); throw new Error('Configuration already exists; refusing to rotate credentials or overwrite .env'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await mkdir(join(directory, '.secrets/pi'), { recursive: true, mode: 0o700 });
  const secret = () => randomBytes(32).toString('hex');
  const values = { LANGFUSE_URL: 'http://localhost:3000', LANGFUSE_PORT: '3000', MINIO_PORT: '9090',
    POSTGRES_PASSWORD: secret(), CLICKHOUSE_PASSWORD: secret(), REDIS_PASSWORD: secret(), MINIO_PASSWORD: secret(),
    LANGFUSE_SALT: secret(), LANGFUSE_ENCRYPTION_KEY: secret(), LANGFUSE_NEXTAUTH_SECRET: secret(),
    LANGFUSE_PUBLIC_KEY: `pk-lf-${secret()}`, LANGFUSE_SECRET_KEY: `sk-lf-${secret()}`,
    LANGFUSE_ADMIN_EMAIL: 'admin@localhost.test', LANGFUSE_ADMIN_PASSWORD: secret() };
  await writeFile(envPath, Object.entries(values).map(([k,v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
  const headers = { Authorization: `Basic ${Buffer.from(`${values.LANGFUSE_PUBLIC_KEY}:${values.LANGFUSE_SECRET_KEY}`).toString('base64')}`, 'x-langfuse-ingestion-version': '4' };
  await writeFile(join(directory, '.secrets/pi.env'), `PI_TELEMETRY_OTEL_HEADERS=${JSON.stringify(headers)}\n`, { mode: 0o600, flag: 'wx' });
  await writeFile(join(directory, '.secrets/provider.env'), '# Optional provider API key, for example OPENAI_API_KEY=...\n', { mode: 0o600, flag: 'wx' });
  if (piAgent) await importAuth(piAgent, join(directory, '.secrets/pi'));
  await writeJson(join(directory, '.secrets/initialization.json'), { project_id: 'pi-compaction', admin_email: values.LANGFUSE_ADMIN_EMAIL });
}
if (import.meta.main) {
  const index = process.argv.indexOf('--pi-agent');
  await setup(resolve(import.meta.dir, '../../docker'), index >= 0 ? resolve(process.argv[index + 1]) : undefined);
  console.log('Initialized docker/.env and docker/.secrets (not tracked by Git). Login credentials are in docker/.env.');
}
