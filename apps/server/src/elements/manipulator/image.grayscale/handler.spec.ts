import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FileRef, NodeInput, OriginContext } from '@elsync/shared';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { ElementContext } from '../../element-handler.js';
import { createImageGrayscaleHandler } from './handler.js';

function makeTestContext(
  buffers: Map<string, { buf: Buffer; name: string; mime: string }>,
  config: unknown,
): ElementContext {
  const origin: OriginContext = {
    tenantId: '00000000-0000-0000-0000-000000000001',
    namespace: 'routine:test',
    runId: randomUUID(),
    sourceType: 'manual',
    triggeredAt: new Date().toISOString(),
  };

  return {
    origin,
    invocation: 'graph',
    node: {
      id: 'bw-1',
      routineId: randomUUID(),
      config,
      contextMode: 'result_only',
      preserveIncomingKind: false,
    },
    secrets: {
      get: () => Promise.reject(new Error('not expected')),
    },
    artifacts: {
      async write(name, data, mime) {
        const buf = Buffer.isBuffer(data)
          ? data
          : await (async () => {
              const chunks: Buffer[] = [];
              for await (const c of data) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
              return Buffer.concat(chunks);
            })();
        const id = randomUUID();
        const uri = `file:///tmp/${id}-${name}`;
        buffers.set(uri, { buf, name, mime });
        return { name, mime, sizeBytes: buf.byteLength, sha256: '0'.repeat(64), uri };
      },
      read(ref) {
        const stored = buffers.get(ref.uri);
        if (!stored) throw new Error(`Missing artifact ${ref.uri}`);
        return Readable.from(stored.buf);
      },
    },
    ledger: {
      expectWrite: () => Promise.resolve(),
    },
    llm: {
      complete: () => Promise.reject(new Error('not expected')),
    },
    progress: () => {},
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    signal: new AbortController().signal,
  };
}

function makeInput(fileRef: FileRef, ctx: ElementContext): NodeInput {
  return {
    current: {
      payloadId: randomUUID(),
      origin: ctx.origin,
      kind: 'image',
      itemKey: fileRef.name,
      files: [fileRef],
      meta: {},
      lineage: [],
      producedBy: { nodeId: 'src-1', elementKey: 'local.folder.source', elementVersion: '1.0.0' },
      createdAt: new Date().toISOString(),
    },
  };
}

describe('image.grayscale handler (T06)', () => {
  it('converts color JPEG with EXIF orientation 6 into 1-channel b-w JPEG preserving EXIF and template name', async () => {
    // 4x2 цветное изображение (красно-зелёно-синие пиксели) + EXIF Orientation = 6
    const rawRgb = Buffer.from([
      255, 0, 0, 0, 255, 0, 0, 0, 255, 200, 100, 50, 10, 200, 30, 250, 20, 90, 40, 80, 220, 255,
      255, 0,
    ]);
    const srcJpeg = await sharp(rawRgb, { raw: { width: 4, height: 2, channels: 3 } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 95 })
      .toBuffer();

    const artifacts = new Map<string, { buf: Buffer; name: string; mime: string }>();
    const srcUri = 'file:///tmp/src-photo.jpg';
    artifacts.set(srcUri, { buf: srcJpeg, name: 'vacation.jpg', mime: 'image/jpeg' });
    const srcRef: FileRef = {
      name: 'vacation.jpg',
      mime: 'image/jpeg',
      sizeBytes: srcJpeg.byteLength,
      sha256: 'a'.repeat(64),
      uri: srcUri,
    };

    const ctx = makeTestContext(artifacts, { provider: 'local', nameTemplate: '{name}_bw{ext}' });
    const handler = createImageGrayscaleHandler();
    const res = await handler.process(makeInput(srcRef, ctx), ctx);
    const output = Array.isArray(res) ? res[0] : res;
    const outRef = output?.files?.[0];
    expect(outRef?.name).toBe('vacation_bw.jpg');
    expect(outRef?.mime).toBe('image/jpeg');

    const storedOut = outRef ? artifacts.get(outRef.uri) : undefined;
    if (!storedOut) throw new Error('Missing output artifact');
    const outBuf = storedOut.buf;
    const meta = await sharp(outBuf).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.channels).toBe(1);
    expect(meta.orientation).toBe(6);

    // Если декодировать в RGB, все пиксели имеют R === G === B
    const rgb = await sharp(outBuf).toColorspace('srgb').raw().toBuffer();
    for (let i = 0; i < rgb.length; i += 3) {
      expect(rgb[i]).toBe(rgb[i + 1]);
      expect(rgb[i + 1]).toBe(rgb[i + 2]);
    }
  });

  it('supports target format change via nameTemplate ({name}_gray.png → PNG 1-channel)', async () => {
    const srcPng = await sharp({
      create: { width: 3, height: 3, channels: 3, background: { r: 120, g: 40, b: 210 } },
    })
      .png()
      .toBuffer();

    const artifacts = new Map<string, { buf: Buffer; name: string; mime: string }>();
    const srcUri = 'file:///tmp/src-pic.png';
    artifacts.set(srcUri, { buf: srcPng, name: 'portrait.jpg', mime: 'image/jpeg' });
    const srcRef: FileRef = {
      name: 'portrait.jpg',
      mime: 'image/jpeg',
      sizeBytes: srcPng.byteLength,
      sha256: 'b'.repeat(64),
      uri: srcUri,
    };

    const ctx = makeTestContext(artifacts, { provider: 'local', nameTemplate: '{name}_gray.png' });
    const handler = createImageGrayscaleHandler();
    const res = await handler.process(makeInput(srcRef, ctx), ctx);
    const output = Array.isArray(res) ? res[0] : res;

    const outRef = output?.files?.[0];
    expect(outRef?.name).toBe('portrait_gray.png');
    expect(outRef?.mime).toBe('image/png');

    const storedOut = outRef ? artifacts.get(outRef.uri) : undefined;
    if (!storedOut) throw new Error('Missing output artifact');
    const meta = await sharp(storedOut.buf).metadata();
    expect(meta.format).toBe('png');
    expect(meta.channels).toBe(1);
  });

  it('throws typed IMAGE_AI_PROVIDER_NOT_CONFIGURED when provider="ai"', async () => {
    const artifacts = new Map<string, { buf: Buffer; name: string; mime: string }>();
    const ctx = makeTestContext(artifacts, { provider: 'ai' });
    const handler = createImageGrayscaleHandler();
    const dummyRef: FileRef = {
      name: 'a.jpg',
      mime: 'image/jpeg',
      sizeBytes: 10,
      sha256: 'c'.repeat(64),
      uri: 'file:///tmp/a.jpg',
    };

    await expect(handler.process(makeInput(dummyRef, ctx), ctx)).rejects.toMatchObject({
      code: 'IMAGE_AI_PROVIDER_NOT_CONFIGURED',
    });
  });
});
