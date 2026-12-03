import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { PayloadKind } from '@elsync/shared';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tiff', '.svg']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.opus', '.m4a', '.flac', '.webm']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi']);

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
};

export function detectKindAndMimeByName(
  fileName: string,
  fallbackMime?: string,
): { kind: PayloadKind; mime: string } {
  const ext = path.extname(fileName).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? fallbackMime ?? 'application/octet-stream';
  if (IMAGE_EXT.has(ext) || mime.startsWith('image/')) return { kind: 'image', mime };
  if (AUDIO_EXT.has(ext) || mime.startsWith('audio/')) return { kind: 'audio', mime };
  if (VIDEO_EXT.has(ext) || mime.startsWith('video/')) return { kind: 'video', mime };
  return { kind: 'file', mime };
}

export async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw).replace(/[\0/\\]/g, '_');
  if (base === '' || base === '.' || base === '..') return `item-${randomUUID()}`;
  return base;
}

export function applyNameTemplate(origName: string, template: string | undefined): string {
  const clean = sanitizeFileName(origName);
  if (!template) return clean;
  const ext = path.extname(clean);
  const name = ext.length > 0 ? clean.slice(0, -ext.length) : clean;
  const rendered = template.replaceAll('{name}', name).replaceAll('{ext}', ext);
  return sanitizeFileName(rendered);
}
