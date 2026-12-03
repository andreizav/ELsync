import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { parseChatCommand } from '../chat/chat.service.js';
import { createWebhookRawBodyMiddleware, type WebhookIncomingMessage } from './webhook-raw-body.js';
import { safeHexEquals } from './webhooks.service.js';

function fakeRequest(url: string, headers: Record<string, string> = {}) {
  const req = new EventEmitter() as unknown as WebhookIncomingMessage & { resume: () => void };
  Object.assign(req, { url, headers, resume: vi.fn() });
  return req;
}

function fakeResponse() {
  const res = { statusCode: 200, headersSent: false, setHeader: vi.fn(), end: vi.fn() };
  return res as unknown as ServerResponse & { end: ReturnType<typeof vi.fn> };
}

describe('createWebhookRawBodyMiddleware', () => {
  it('пропускает запросы вне /webhooks/ без чтения тела', () => {
    const next = vi.fn();
    const req = fakeRequest('/api/v1/health');
    createWebhookRawBodyMiddleware(8)(req as IncomingMessage, fakeResponse(), next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.rawBody).toBeUndefined();
  });

  it('собирает сырое тело и помечает его прочитанным для body-parser', () => {
    const next = vi.fn();
    const req = fakeRequest('/webhooks/default/orders');
    createWebhookRawBodyMiddleware(16)(req as IncomingMessage, fakeResponse(), next);
    (req as unknown as EventEmitter).emit('data', Buffer.from('{"a":'));
    (req as unknown as EventEmitter).emit('data', Buffer.from('1}'));
    (req as unknown as EventEmitter).emit('end');
    expect(next).toHaveBeenCalledOnce();
    expect(req.rawBody?.toString()).toBe('{"a":1}');
    expect(req._body).toBe(true);
  });

  it('413 по Content-Length и по фактическому размеру', () => {
    const next = vi.fn();
    const declared = fakeResponse();
    createWebhookRawBodyMiddleware(4)(
      fakeRequest('/webhooks/default/x', { 'content-length': '5' }) as IncomingMessage,
      declared,
      next,
    );
    expect(declared.statusCode).toBe(413);

    const streamed = fakeResponse();
    const req = fakeRequest('/webhooks/default/x');
    createWebhookRawBodyMiddleware(4)(req as IncomingMessage, streamed, next);
    (req as unknown as EventEmitter).emit('data', Buffer.from('12345'));
    (req as unknown as EventEmitter).emit('end');
    expect(streamed.statusCode).toBe(413);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('safeHexEquals / parseChatCommand', () => {
  it('сравнивает хэши, разная длина — false', () => {
    expect(safeHexEquals('ab12', 'ab12')).toBe(true);
    expect(safeHexEquals('ab12', 'ab13')).toBe(false);
    expect(safeHexEquals('ab12', 'ab123')).toBe(false);
  });

  it('разбирает /команду с аргументами', () => {
    expect(parseChatCommand('/photos-bw  2026 лето ')).toEqual({
      command: '/photos-bw',
      args: '2026 лето',
    });
    expect(parseChatCommand('/report')).toEqual({ command: '/report', args: '' });
    expect(parseChatCommand('привет /report')).toBeNull();
    expect(parseChatCommand('/Bad')).toBeNull();
  });
});
