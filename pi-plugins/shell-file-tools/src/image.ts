import { createReadToolDefinition, type ExtensionToolContext } from '@earendil-works/pi-coding-agent';

export function couldBeImage(bytes: Buffer): boolean {
  return [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from([255, 216, 255]),
    Buffer.from('GIF87a'), Buffer.from('GIF89a'), Buffer.from('RIFF'), Buffer.from('BM')]
    .some(signature => bytes.subarray(0, Math.min(bytes.length, signature.length)).equals(signature.subarray(0, Math.min(bytes.length, signature.length))));
}

/** Check container boundaries only; Pi's native decoder validates image contents. */
export function singleImageMime(bytes: Buffer): string | undefined {
  const ascii = (start: number, end: number) => bytes.toString('ascii', start, end);
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && ascii(12, 16) === 'IHDR') {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset), type = ascii(offset + 4, offset + 8);
      offset += length + 12;
      if (offset > bytes.length || type === 'acTL') return;
      if (type === 'IEND') return length === 0 && offset === bytes.length ? 'image/png' : undefined;
    }
    return;
  }
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2, scan = false;
    while (offset < bytes.length) {
      if (scan) {
        while (offset < bytes.length && bytes[offset] !== 255) offset++;
      }
      if (bytes[offset++] !== 255) return;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (scan && (marker === 0 || (marker >= 208 && marker <= 215))) continue;
      scan = false;
      if (marker === 217) return offset === bytes.length ? 'image/jpeg' : undefined;
      if (marker === 216 || marker === 247 || offset + 2 > bytes.length) return;
      if (marker === 1) continue;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return;
      offset += length;
      if (marker === 218) scan = true;
    }
    return;
  }
  if (bytes.length >= 14 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) {
    let offset = 13 + ((bytes[10] & 128) ? 3 * (1 << ((bytes[10] & 7) + 1)) : 0);
    const blocks = () => {
      while (offset < bytes.length) {
        const length = bytes[offset++];
        if (!length) return true;
        offset += length;
      }
      return false;
    };
    while (offset < bytes.length) {
      const marker = bytes[offset++];
      if (marker === 59) return offset === bytes.length ? 'image/gif' : undefined;
      if (marker === 33) { offset++; if (!blocks()) return; }
      else if (marker === 44) {
        if (offset + 9 > bytes.length) return;
        const flags = bytes[offset + 8];
        offset += 9 + ((flags & 128) ? 3 * (1 << ((flags & 7) + 1)) : 0) + 1;
        if (!blocks()) return;
      } else return;
    }
    return;
  }
  if (bytes.length >= 20 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length) {
    let offset = 12;
    while (offset + 8 <= bytes.length) { const length = bytes.readUInt32LE(offset + 4); offset += 8 + length + (length & 1); }
    return offset === bytes.length ? 'image/webp' : undefined;
  }
  if (bytes.length >= 26 && ascii(0, 2) === 'BM' && bytes.readUInt32LE(2) === bytes.length) return 'image/bmp';
}
export async function imageResult(bytes: Buffer, ctx: ExtensionToolContext, signal?: AbortSignal) {
  const mime = singleImageMime(bytes);
  if (!mime || signal?.aborted) return;
  if (ctx.model && !ctx.model.input.includes('image')) {
    return { content: [{ type: 'text' as const, text: 'Current model does not support images.' }], details: {} };
  }
  const reader = createReadToolDefinition(ctx.cwd, { operations: {
    access: () => Promise.resolve(), readFile: () => Promise.resolve(bytes), detectImageMimeType: () => Promise.resolve(mime),
  } });
  try {
    const result = await reader.execute('stdout', { path: 'stdout' }, signal, undefined, ctx);
    if (!result.content.some(block => block.type === 'image') || signal?.aborted) return;
    return { ...result, content: [{ type: 'text' as const, text: 'The following image represents bash stdout.' }, ...result.content] };
  } catch { return; }
}
