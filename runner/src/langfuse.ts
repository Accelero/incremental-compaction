import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
export async function langfuseConfig() {
  const env = Object.fromEntries((await readFile(resolve(import.meta.dir, '../../docker/.env'), 'utf8'))
    .split('\n').filter(line => line && !line.startsWith('#')).map(line => { const i = line.indexOf('='); return [line.slice(0,i), line.slice(i+1)]; }));
  if (!env.LANGFUSE_URL || !env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY) throw new Error('Initialize docker/.env first');
  return { url: env.LANGFUSE_URL, headers: { Authorization: `Basic ${Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString('base64')}`, 'x-langfuse-ingestion-version': '4' } };
}
