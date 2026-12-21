import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBashToolDefinition, createEventBus, SessionManager, type ExtensionAPI, type ExtensionToolContext, type ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { PhotonImage } from '@silvia-odwyer/photon-node';
import { singleImageMime, imageResult } from '../src/image.ts';
import { captureBash } from '../src/bash.ts';
import extension from '../index.ts';

// A real PNG with valid checksums, compressed pixel data and an exact IEND boundary.
export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const ctx = (cwd: string, vision = true) => ({ cwd, hasUI: false, sessionManager: SessionManager.inMemory(cwd),
  model: { ...builtinModels().getModel('anthropic', 'claude-sonnet-4-5'), input: vision ? ['text', 'image'] : ['text'] } }) as unknown as ExtensionToolContext;

test('only one complete image is attached, using native Pi decoding and capability notes', async () => {
  const context = ctx('/tmp');
  expect(singleImageMime(png)).toBe('image/png');
  for (const bytes of [png.subarray(0, -1), Buffer.concat([png, png]), Buffer.concat([Buffer.from('log\n'), png]), Buffer.concat([png, Buffer.from('log\n')]), Buffer.from('audio/video/text')]) {
    expect(singleImageMime(bytes)).toBeUndefined(); expect(await imageResult(bytes, context)).toBeUndefined();
  }
  const image = await imageResult(png, context);
  expect(image?.content.some(b => b.type === 'image')).toBe(true);
  expect(image?.content[0]).toMatchObject({ type: 'text', text: 'The following image represents bash stdout.' });
  expect(JSON.stringify(await imageResult(png, ctx('/tmp', false)))).toContain('Current model does not support images');
  const damaged = Buffer.from(png); damaged.fill(0, 41, 51);
  expect(await imageResult(damaged, context)).toBeUndefined();
});

test('single-image framing covers each native Pi format and rejects trailing objects', async () => {
  const pixel = PhotonImage.new_from_byteslice(png);
  const bmp = Buffer.alloc(58); bmp.write('BM'); bmp.writeUInt32LE(58, 2); bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(1, 18); bmp.writeInt32LE(1, 22); bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28); bmp.writeUInt32LE(4, 34); bmp[56] = 255;
  try {
    for (const [bytes, mime] of [[png, 'image/png'], [Buffer.from(pixel.get_bytes_jpeg(80)), 'image/jpeg'],
      [Buffer.from(pixel.get_bytes_webp()), 'image/webp'], [Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'), 'image/gif'], [bmp, 'image/bmp']] as const) {
      expect(singleImageMime(bytes)).toBe(mime);
      expect((await imageResult(bytes, ctx('/tmp')))?.content.some(b => b.type === 'image')).toBe(true);
      expect(singleImageMime(Buffer.concat([bytes, Buffer.from('text')]))).toBeUndefined();
      expect(singleImageMime(Buffer.concat([bytes, bytes]))).toBeUndefined();
      expect(singleImageMime(bytes.subarray(0, -1))).toBeUndefined();
    }
  } finally { pixel.free(); }
});

test('raw capture preserves fragmented bytes, stderr, text formatting, redirects, pipes and cancellation', async () => {
  const dir = await mkdtemp('/tmp/pi-image-capture-');
  try {
    await writeFile(join(dir, 'image.png'), png);
    const capture = captureBash(1024);
    const tool = createBashToolDefinition(dir, { operations: capture.operations });
    await tool.execute('capture', { command: "head -c 9 image.png; sleep 0.01; tail -c +10 image.png; printf 'diagnostic' >&2" }, undefined, undefined, ctx(dir));
    expect(capture.stdout()).toEqual(png); expect(capture.stderr()?.toString()).toBe('diagnostic');
    const pipe = captureBash(1024);
    await createBashToolDefinition(dir, { operations: pipe.operations }).execute('pipe', { command: 'cat image.png | cat > copy.png' }, undefined, undefined, ctx(dir));
    expect(pipe.stdout()?.length).toBe(0); expect(await readFile(join(dir, 'copy.png'))).toEqual(png);
    for (const command of ["printf 'stdout'; printf 'stderr' >&2", "printf 'error' >&2; exit 3", "printf 'text'; sleep 1"]) {
      const args = { command, ...(command.includes('sleep') ? { timeout: 0.03 } : {}) };
      const native = await createBashToolDefinition(dir).execute('native', args, undefined, undefined, ctx(dir)).catch((e: unknown) => String(e));
      const custom = await createBashToolDefinition(dir, { operations: captureBash(1024).operations }).execute('custom', args, undefined, undefined, ctx(dir)).catch((e: unknown) => String(e));
      expect(custom).toEqual(native);
    }
    const small = captureBash(8);
    await createBashToolDefinition(dir, { operations: small.operations }).execute('small', { command: 'cat image.png' }, undefined, undefined, ctx(dir));
    expect(small.stdout()).toBeUndefined();
    const controller = new AbortController();
    const cancelled = createBashToolDefinition(dir, { operations: captureBash(1024).operations }).execute('cancel', { command: 'sleep 10' }, controller.signal, undefined, ctx(dir));
    setTimeout(() => controller.abort(), 20);
    expect(await cancelled.catch((e: unknown) => String(e))).toContain('Command aborted');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('enabled bash translates final image stdout while preserving errors and native text fallback', async () => {
  const dir = await mkdtemp('/tmp/pi-image-extension-');
  try {
    for (const maxImageBytes of [1024, 8]) {
      const path = join(dir, 'config.json'); await writeFile(path, JSON.stringify({ enabled: true, maxImageBytes }));
      await writeFile(join(dir, 'image.png'), png);
      const context = ctx(dir), hooks = new Map<string, (event: unknown, context: ExtensionToolContext) => unknown>();
      let tool = createBashToolDefinition(dir);
      const bus = createEventBus();
      extension({ registerFlag() {}, getFlag: () => path, events: bus, exec: () => Promise.resolve({ code: 0, stdout: '/usr/bin/rg', stderr: '' }),
        on: (name: string, handler: (event: unknown, context: ExtensionToolContext) => unknown) => hooks.set(name, handler),
        registerTool: (definition: typeof tool) => { tool = definition; }, getActiveTools: () => ['bash', 'read'], setActiveTools() {}, appendEntry() {},
      } as unknown as ExtensionAPI);
      const hook = (name: string, event: unknown = {}) => hooks.get(name)?.(event, context);
      await hook('session_start');
      try {
        const result = await tool.execute('image', { command: "cat image.png; printf 'diagnostic' >&2" }, undefined, undefined, context);
        expect(result.content.some(b => b.type === 'image')).toBe(maxImageBytes > png.length);
        if (maxImageBytes <= png.length) continue;
        expect(result.content.filter(b => b.type === 'text').map(b => b.text).join('\n')).toContain('stderr:\ndiagnostic');
        const failed = await tool.execute('failed', { command: 'cat image.png; exit 3' }, undefined, undefined, context);
        expect(failed.content.some(b => b.type === 'image')).toBe(true);
        const patch = await hook('tool_result', { type: 'tool_result', input: { command: 'cat image.png; exit 3' }, toolCallId: 'failed', toolName: 'bash', content: failed.content, details: failed.details, isError: false } satisfies ToolResultEvent) as { isError?: boolean };
        expect(patch.isError).toBe(true);
        for (const command of ['cat image.png; cat image.png', "printf 'log\n'; cat image.png", 'cat image.png > copied.png', 'cat image.png | wc -c']) {
          const mixed = await tool.execute('mixed', { command }, undefined, undefined, context);
          expect(mixed.content.some(b => b.type === 'image')).toBe(false);
        }
        const raw = Bun.spawn([`${import.meta.dir}/../bin/pi-file-read`, '{"path":"image.png"}'], { cwd: dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
        const [code, bytes, error] = await Promise.all([raw.exited, new Response(raw.stdout).arrayBuffer(), new Response(raw.stderr).text()]);
        expect(code).toBe(0); expect(error).toBe(''); expect(Buffer.from(bytes)).toEqual(png);
        const reader = await tool.execute('read-image', { command: 'pi-file-read \'{"path":"image.png"}\'' }, undefined, undefined, context);
        expect(reader.content.some(b => b.type === 'image')).toBe(true);
      } finally { await hook('session_shutdown'); bus.clear(); }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);
