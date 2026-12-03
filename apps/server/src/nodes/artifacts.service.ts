import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Injectable } from '@nestjs/common';
import { FileRefSchema, type FileRef } from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';

const SAFE_FILENAME = /^[^/\\\0]+$/;

/**
 * Хранилище тяжёлых артефактов на диске (`ELSYNC_ARTIFACTS_DIR`, инвариант 3 §3.1).
 * По умолчанию для dev/тестов — `<tmpdir>/elsync-artifacts`.
 */
@Injectable()
export class ArtifactsService {
  readonly baseDir: string;

  constructor() {
    const envDir = process.env['ELSYNC_ARTIFACTS_DIR']?.trim();
    this.baseDir = path.resolve(
      envDir && envDir.length > 0 ? envDir : path.join(tmpdir(), 'elsync-artifacts'),
    );
  }

  async write(
    runId: string,
    payloadId: string,
    name: string,
    data: Buffer | NodeJS.ReadableStream,
    mime: string,
  ): Promise<FileRef> {
    if (!SAFE_FILENAME.test(name) || name === '.' || name === '..') {
      throw new ElsyncError(
        'ARTIFACT_NAME_INVALID',
        'Недопустимое имя файла артефакта',
        { name },
        { status: 400 },
      );
    }
    const dir = path.join(this.baseDir, sanitizeSegment(runId), sanitizeSegment(payloadId));
    const dest = path.resolve(dir, name);
    this.assertInsideBase(dest);
    await mkdir(dir, { recursive: true });

    const hash = createHash('sha256');
    let sizeBytes = 0;

    if (Buffer.isBuffer(data)) {
      hash.update(data);
      sizeBytes = data.byteLength;
      await new Promise<void>((resolve, reject) => {
        const ws = createWriteStream(dest);
        ws.on('error', reject);
        ws.on('finish', resolve);
        ws.end(data);
      });
    } else {
      const readable = data instanceof Readable ? data : Readable.from(data);
      await new Promise<void>((resolve, reject) => {
        const ws = createWriteStream(dest);
        readable.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          hash.update(buf);
          sizeBytes += buf.byteLength;
        });
        readable.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        readable.pipe(ws);
      });
    }

    return FileRefSchema.parse({
      uri: pathToFileURL(dest).href,
      mime,
      sizeBytes,
      sha256: hash.digest('hex'),
      name,
    });
  }

  read(ref: FileRef): NodeJS.ReadableStream {
    const absPath = this.resolveUri(ref.uri);
    return createReadStream(absPath);
  }

  async assertReadable(ref: FileRef): Promise<string> {
    const absPath = this.resolveUri(ref.uri);
    await stat(absPath);
    return absPath;
  }

  resolveUri(uri: string): string {
    if (!uri.startsWith('file:///')) {
      throw new ElsyncError(
        'ARTIFACT_URI_INVALID',
        'Артефакт должен иметь file:// URI',
        { uri },
        { status: 400 },
      );
    }
    let absPath: string;
    try {
      absPath = path.resolve(fileURLToPath(uri));
    } catch {
      throw new ElsyncError(
        'ARTIFACT_URI_INVALID',
        'Некорректный file:// URI артефакта',
        { uri },
        { status: 400 },
      );
    }
    this.assertInsideBase(absPath);
    return absPath;
  }

  private assertInsideBase(absPath: string): void {
    const prefix = this.baseDir.endsWith(path.sep) ? this.baseDir : `${this.baseDir}${path.sep}`;
    if (absPath !== this.baseDir && !absPath.startsWith(prefix)) {
      throw new ElsyncError(
        'ARTIFACT_PATH_FORBIDDEN',
        'Доступ к файлу за пределами ELSYNC_ARTIFACTS_DIR запрещён',
        undefined,
        { status: 403 },
      );
    }
  }
}

function sanitizeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : randomUUID();
}
