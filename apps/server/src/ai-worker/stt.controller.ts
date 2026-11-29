import type { IncomingMessage } from 'node:http';
import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import { STT_MAX_BYTES, type SttResponse } from '@elsync/shared';
import { RequireAction } from '../auth/decorators.js';
import { ElsyncError } from '../common/elsync-error.js';
import { AiWorkerService } from './ai-worker.service.js';

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const STREAM_CAP_BYTES = STT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;

async function readStreamCapped(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const rawChunk of req) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
    total += chunk.byteLength;
    if (total > maxBytes) {
      req.destroy();
      throw new ElsyncError(
        'STT_AUDIO_TOO_LARGE',
        `Размер загружаемого аудио превышает лимит ${STT_MAX_BYTES} байт`,
        { maxBytes: STT_MAX_BYTES },
        { status: 413 },
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** `/api/v1/stt` — прокси голосового ввода в `ai-worker` (§8.2, §12, T07). */
@Controller('stt')
export class SttController {
  constructor(private readonly aiWorker: AiWorkerService) {}

  @Post()
  @HttpCode(200)
  @RequireAction('run')
  async transcribe(@Req() req: IncomingMessage): Promise<SttResponse> {
    const contentType = req.headers['content-type'];
    if (
      typeof contentType !== 'string' ||
      !contentType.toLowerCase().includes('multipart/form-data')
    ) {
      throw new ElsyncError(
        'STT_MULTIPART_REQUIRED',
        'Ожидается multipart/form-data с полем audio',
        undefined,
        { status: 400 },
      );
    }

    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
      const len = Number(contentLengthHeader);
      if (Number.isFinite(len) && len > STREAM_CAP_BYTES) {
        throw new ElsyncError(
          'STT_AUDIO_TOO_LARGE',
          `Размер загружаемого аудио превышает лимит ${STT_MAX_BYTES} байт`,
          { contentLength: len, maxBytes: STT_MAX_BYTES },
          { status: 413 },
        );
      }
    }

    const rawBody = await readStreamCapped(req, STREAM_CAP_BYTES);
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(rawBody), {
        headers: { 'content-type': contentType },
      }).formData();
    } catch {
      throw new ElsyncError(
        'STT_MULTIPART_INVALID',
        'Не удалось разобрать multipart/form-data',
        undefined,
        { status: 400 },
      );
    }

    const audioEntry = form.get('audio') ?? form.get('file');
    if (!audioEntry || typeof audioEntry === 'string') {
      throw new ElsyncError(
        'STT_AUDIO_REQUIRED',
        'В форме отсутствует файл аудио (поле audio)',
        undefined,
        { status: 400 },
      );
    }

    const audioBuf = Buffer.from(await audioEntry.arrayBuffer());
    if (audioBuf.byteLength > STT_MAX_BYTES) {
      throw new ElsyncError(
        'STT_AUDIO_TOO_LARGE',
        `Размер аудио (${audioBuf.byteLength} байт) превышает лимит ${STT_MAX_BYTES} байт`,
        { sizeBytes: audioBuf.byteLength, maxBytes: STT_MAX_BYTES },
        { status: 413 },
      );
    }

    const rawLang = form.get('language');
    const language =
      typeof rawLang === 'string' && rawLang.trim() !== '' ? rawLang.trim() : undefined;

    return this.aiWorker.transcribe({
      audio: audioBuf,
      filename: audioEntry.name || 'audio.webm',
      mimeType: audioEntry.type || 'audio/webm',
      ...(language !== undefined && { language }),
    });
  }
}
