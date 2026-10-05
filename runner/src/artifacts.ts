import { createHash } from 'node:crypto';
import { readdir, readFile, lstat, mkdir, copyFile, writeFile, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { redact } from '../../pi-plugins/telemetry-core/src/redaction.ts';
import type { JsonValue } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { describeProviderError } from '../../shared/usage/errors.ts';
export const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export async function writeJson(path: string, data: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(`${path}.partial`, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await rename(`${path}.partial`, path);
}
/** Fresh copies, never a writable bind mount of the original repo. Symlinks are rejected. */
export async function copyWorkspace(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (['.git', 'node_modules', '.env', '.secrets'].includes(entry.name) || entry.name.startsWith('.env.')) continue;
    const from = join(source, entry.name), to = join(target, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Workspace symlinks are unsupported; prepare a self-contained task snapshot');
    if (entry.isDirectory()) await copyWorkspace(from, to);
    else if (entry.isFile()) await copyFile(from, to);
    else throw new Error('Unsupported workspace entry');
  }
}
export async function hashes(dir: string, prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of await readdir(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const path = join(dir, name), relative = join(prefix, name), stat = await lstat(path);
    if (stat.isSymbolicLink()) { result[relative] = 'symlink:not-followed'; continue; }
    if (stat.isDirectory()) Object.assign(result, await hashes(path, relative));
    else if (stat.isFile()) result[relative] = digest(await readFile(path));
  }
  return result;
}
export function sanitize(value: unknown, secrets: string[] = [], recordContents = false): JsonValue {
  const diagnostics = (item: JsonValue): JsonValue => {
    if (Array.isArray(item)) return item.map(diagnostics);
    if (item !== null && typeof item === 'object') {
      const result = Object.fromEntries(Object.entries(item).map(([key, child]) => [key, diagnostics(child)]));
      if (typeof item.errorMessage === 'string') result.provider_error = describeProviderError(item.errorMessage);
      return result;
    }
    return item;
  };
  return redact(diagnostics(JSON.parse(JSON.stringify(value)) as JsonValue), { values: secrets, allowContent: recordContents,
    keys: recordContents ? [] : ['text', 'delta', 'partial', 'arguments', 'args', 'result', 'errorMessage', 'stack', 'systemPrompt', 'prompts'] });
}
