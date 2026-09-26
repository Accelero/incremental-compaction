import { test, expect } from 'bun:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelCache } from '../src/model-cache.ts';

test('model cache reuses downloads and bypasses persistence when explicitly disabled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'model-cache-'));
  try {
    const first = await modelCache(root, 'downloads');
    if (!first) throw new Error('Expected cache');
    await writeFile(join(first.directory, 'hub', 'fixture'), 'downloaded');
    const second = await modelCache(root, 'downloads');
    expect(second).toEqual(first);
    expect(await readFile(join(first.directory, 'hub', 'fixture'), 'utf8')).toBe('downloaded');
    expect(first.args).toContain('HF_HUB_CACHE=/model-cache/hub');
    expect(first.args.join(' ')).not.toContain('HF_HOME');
    expect(await modelCache(root, 'off')).toBeNull();
  } finally { await rm(root, { recursive: true, force: true }); }
});
