import { access, chmod, copyFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
export async function importAuth(source: string, target: string) {
  await access(join(source, 'auth.json'));
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of ['auth.json', 'models-store.json', 'models.json']) {
    try { await copyFile(join(source, name), join(target, name)); await chmod(join(target, name), 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
if (import.meta.main) {
  await importAuth(resolve(process.argv[2] ?? join(homedir(), '.pi/agent')), resolve(import.meta.dir, '../../docker/.secrets/pi'));
  console.log('Imported Pi provider credentials and model configuration; no sessions or prompts copied.');
}
