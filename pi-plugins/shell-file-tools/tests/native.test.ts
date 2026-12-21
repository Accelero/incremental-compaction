import { expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createEditToolDefinition, createReadToolDefinition, type ExtensionToolContext, type EditToolInput } from '@earendil-works/pi-coding-agent';
import { cli } from './fixtures.ts';
import { FeedbackChannel } from '../src/channel.ts';
import { defaults } from '../src/config.ts';
import type { Feedback } from '../src/protocol.ts';

const env = { PATH: process.env.PATH };
test('CLI editor matches pinned Pi successes, failures, normalization and compatibility preparation', async () => {
  const dir = await mkdtemp('/tmp/pi-native-parity-');
  const cases = [
    { text: 'alpha\nbeta\ngamma\n', edits: [{ oldText: 'alpha', newText: 'ALPHA' }, { oldText: 'gamma', newText: 'GAMMA' }] },
    { text: 'same same\n', edits: [{ oldText: 'same', newText: 'new' }] },
    { text: 'original\n', edits: [{ oldText: 'absent', newText: 'new' }] },
    { text: 'original\n', edits: [{ oldText: 'original', newText: 'original' }] },
    { text: 'a “quote” — here   \nend\n', edits: [{ oldText: 'a "quote" - here', newText: 'replacement' }] },
    { text: '\ufeffalpha\r\nbeta\r\n', edits: [{ oldText: 'alpha\nbeta', newText: 'new\nlines' }] },
    { text: 'abcdef', edits: [{ oldText: 'abc', newText: 'x' }, { oldText: 'bcd', newText: 'y' }] },
    { text: 'alpha beta', edits: [{ oldText: 'alpha', newText: 'beta' }, { oldText: 'beta', newText: 'gamma' }] },
    { text: 'original', edits: [{ oldText: '', newText: 'new' }] },
    { text: 'original', edits: [] },
  ];
  try {
    for (const fixture of cases) {
      const file = join(dir, 'file.txt');
      const input = { path: file, edits: fixture.edits };
      await writeFile(file, fixture.text);
      const native = createEditToolDefinition(dir);
      let expected = '', failure = false;
      try { expected = (await native.execute('native', input, undefined, undefined, { cwd: dir } as ExtensionToolContext)).content.filter(b => b.type === 'text').map(b => b.text).join('\n'); }
      catch (error) { failure = true; expected = error instanceof Error ? error.message : String(error); }
      const expectedFile = await readFile(file);
      await writeFile(file, fixture.text);
      const result = await cli('edit', [JSON.stringify(input)], env, dir);
      expect(result).toEqual({ code: failure ? 1 : 0, stdout: failure ? '' : expected, stderr: failure ? `${expected}\n` : '' });
      expect(await readFile(file)).toEqual(expectedFile);
      expect((await readdir(dir)).some(name => name.endsWith('.lock'))).toBe(false);
    }
    for (const input of [
      { path: 'file.txt', edits: JSON.stringify([{ oldText: 'original', newText: 'new' }]) },
      { path: 'file.txt', edits: { oldText: 'original', newText: 'new' } },
      { path: 'file.txt', oldText: 'original', newText: 'new' },
    ]) {
      await writeFile(join(dir, 'file.txt'), 'original');
      expect((await cli('edit', [JSON.stringify(input)], env, dir)).code).toBe(0);
      expect(await readFile(join(dir, 'file.txt'), 'utf8')).toBe('new');
    }
    const missing: EditToolInput = { path: join(dir, 'missing'), edits: [{ oldText: 'x', newText: 'y' }] };
    const nativeError = await createEditToolDefinition(dir).execute('native', missing, undefined, undefined, { cwd: dir } as ExtensionToolContext).catch((e: unknown) => e);
    expect((await cli('edit', [JSON.stringify(missing)], env, dir)).stderr).toBe(`${String(nativeError).replace(/^Error: /, '')}\n`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test('CLI text reader matches Pi offsets, limits, large lines, truncation and errors', async () => {
  const dir = await mkdtemp('/tmp/pi-read-parity-');
  try {
    for (const [text, options] of [
      ['first\nsecond\nthird', {}], ['first\nsecond\nthird', { offset: 2, limit: 1 }],
      ['first', { offset: 9 }], [Array.from({ length: 2200 }, (_, i) => `line ${i}`).join('\n'), {}],
      ['x'.repeat(60000), {}], ['\ufeffalpha\r\nbeta\r\n', {}],
    ] as [string, { offset?: number; limit?: number }][]) {
      await writeFile(join(dir, 'file.txt'), text);
      const input = { path: 'file.txt', ...options };
      let expected = '', failure = false;
      try { expected = (await createReadToolDefinition(dir).execute('native', input, undefined, undefined, { cwd: dir } as ExtensionToolContext)).content.filter(b => b.type === 'text').map(b => b.text).join('\n'); }
      catch (error) { failure = true; expected = error instanceof Error ? error.message : String(error); }
      expect(await cli('read', [JSON.stringify(input)], env, dir)).toEqual({ code: failure ? 1 : 0, stdout: failure ? '' : expected, stderr: failure ? `${expected}\n` : '' });
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20000);

test('CLI edit does not require write permission on the parent directory', async () => {
  const dir = await mkdtemp('/tmp/pi-edit-parent-'), parent = join(dir, 'readonly');
  await mkdir(parent); await writeFile(join(parent, 'file'), 'original'); await chmod(parent, 0o500);
  try {
    const input = { path: 'readonly/file', edits: [{ oldText: 'original', newText: 'replacement' }] };
    const native = await createEditToolDefinition(dir).execute('native', input, undefined, undefined, { cwd: dir } as ExtensionToolContext);
    await writeFile(join(parent, 'file'), 'original');
    const result = await cli('edit', [JSON.stringify(input)], env, dir);
    expect(result.code).toBe(0); expect(result.stderr).toBe('');
    expect(result.stdout).toBe(native.content.filter(b => b.type === 'text').map(b => b.text).join('\n'));
    expect(await readFile(join(parent, 'file'), 'utf8')).toBe('replacement');
  } finally { await chmod(parent, 0o700); await rm(dir, { recursive: true, force: true }); }
});

test('real CLI edits produce optional JSON diff feedback and serialize concurrent processes', async () => {
  const dir = await mkdtemp('/tmp/pi-edit-feedback-'), channel = new FeedbackChannel(defaults), events: Feedback[] = [];
  await channel.start();
  try {
    const command = channel.openCommand(e => events.push(e));
    const socketEnv = { ...env, PI_FILE_TOOLS_SOCKET: channel.path, PI_FILE_TOOLS_COMMAND_ID: command };
    await writeFile(join(dir, 'file'), 'alpha beta');
    const results = await Promise.all([
      cli('edit', [JSON.stringify({ path: 'file', edits: [{ oldText: 'alpha', newText: 'ALPHA' }] })], socketEnv, dir),
      cli('edit', [JSON.stringify({ path: 'file', edits: [{ oldText: 'beta', newText: 'BETA' }] })], socketEnv, dir),
    ]);
    expect(results.map(r => r.code)).toEqual([0, 0]);
    expect(await readFile(join(dir, 'file'), 'utf8')).toBe('ALPHA BETA');
    const terminal = events.filter(e => e.result);
    expect(terminal).toHaveLength(2);
    expect(terminal.every(e => e.implementation === 'pi_builtin' && !e.synthetic && e.result?.status === 'success')).toBe(true);
    expect(terminal.every(e => e.content?.diffs?.[0].text.includes('@@'))).toBe(true);
    expect(channel.finishCommand(command)).toEqual([]);
    for (const socket of [undefined, '/tmp/nonexistent-file-feedback']) {
      await writeFile(join(dir, 'file'), 'alpha');
      expect((await cli('edit', [JSON.stringify({ path: 'file', edits: [{ oldText: 'alpha', newText: 'done' }] })], { ...env, PI_FILE_TOOLS_SOCKET: socket, PI_FILE_TOOLS_COMMAND_ID: 'command' }, dir)).code).toBe(0);
      expect(await readFile(join(dir, 'file'), 'utf8')).toBe('done');
    }
    const child = Bun.spawn([`${import.meta.dir}/../bin/pi-file-edit`, '-'], { cwd: dir, env, stdin: new Blob([JSON.stringify({ path: 'file', oldText: 'done', newText: 'stdin input' })]), stdout: 'pipe', stderr: 'pipe' });
    expect(await child.exited).toBe(0);
    expect(await readFile(join(dir, 'file'), 'utf8')).toBe('stdin input');
  } finally { await channel.close(); await rm(dir, { recursive: true, force: true }); }
}, 15000);
