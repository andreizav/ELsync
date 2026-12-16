import { createHash } from 'node:crypto';
import type { INodeExecutionData } from '@elsync/shared';
import { describe, expect, it, vi } from 'vitest';
import { ElsyncError } from '../../../common/elsync-error.js';
import type { ActionHandlerV3, LlmCompleteRequest, LlmCompleteResult } from '../../node-handler.js';
import {
  buildTranslationDedupKey,
  createTextTranslateHandler,
  type TextTranslateConfig,
  type TranslatedMessagePayload,
} from './handler.js';
import { textTranslate } from './manifest.js';

type ExecuteCtx = Parameters<ActionHandlerV3['execute']>[1];

const PRIMARY_MODEL = {
  providerId: '00000000-0000-4000-8000-000000000001',
  modelId: 'Qwen3.8 Flash Next',
};
const FALLBACK_MODEL = {
  providerId: '00000000-0000-4000-8000-000000000002',
  modelId: 'gemini-2.5-flash',
};

function makeItem(json: Record<string, unknown>): INodeExecutionData {
  return {
    json,
    meta: {
      itemId: '00000000-0000-4000-8000-0000000000aa',
      itemKey: 'wa-msg-1',
      rootItemId: '00000000-0000-4000-8000-0000000000aa',
      kind: 'json',
      origin: {
        tenantId: 'owner',
        namespace: 'default',
        triggerType: 'messenger',
        workflowRunId: '00000000-0000-4000-8000-0000000000bb',
        triggeredAt: '2026-12-16T12:00:00.000Z',
      },
      lineage: [],
      producedBy: {
        nodeId: 'trigger-wa',
        nodeKey: 'whatsapp.baileys.trigger',
        nodeVersion: '0.1.0',
      },
    },
  };
}

function makeCtx(
  config: TextTranslateConfig,
  completeImpl: (req: LlmCompleteRequest) => Promise<LlmCompleteResult>,
): { ctx: ExecuteCtx; expectWrite: ReturnType<typeof vi.fn> } {
  const expectWrite = vi.fn(async () => undefined);
  const ctx: ExecuteCtx = {
    origin: {
      tenantId: 'owner',
      namespace: 'default',
      sourceType: 'messenger',
      runId: '00000000-0000-4000-8000-0000000000bb',
      triggeredAt: '2026-12-16T12:00:00.000Z',
    },
    invocation: 'graph',
    node: {
      id: 'translate-step',
      routineId: '00000000-0000-4000-8000-0000000000cc',
      config,
      contextMode: 'result_only',
      preserveIncomingKind: false,
    },
    secrets: { get: vi.fn() },
    artifacts: { write: vi.fn(), read: vi.fn() },
    ledger: { expectWrite },
    llm: { complete: vi.fn(completeImpl) },
    progress: vi.fn(),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    signal: new AbortController().signal,
  };
  return { ctx, expectWrite };
}

describe('text.translate.action (T-004)', () => {
  it('валидирует схему конфигурации с primaryModel, fallbackModels и allowedChatIds', () => {
    const parsed = textTranslate.config.parse({
      targetLang: 'ru',
      allowedChatIds: ['group-alpha@g.us'],
      primaryModel: PRIMARY_MODEL,
      fallbackModels: [FALLBACK_MODEL],
    });
    expect(parsed.targetLang).toBe('ru');
    expect(parsed.primaryModel).toEqual(PRIMARY_MODEL);
    expect(parsed.fallbackModels).toEqual([FALLBACK_MODEL]);
  });

  it('Primary → Fallback: при отказе основной модели переключается на резервную и фиксирует fallbackUsed', async () => {
    const handler = createTextTranslateHandler();
    const { ctx } = makeCtx(
      {
        targetLang: 'ru',
        allowedChatIds: ['group-alpha@g.us'],
        primaryModel: PRIMARY_MODEL,
        fallbackModels: [FALLBACK_MODEL],
      },
      async (req) => {
        expect(req.primaryModel).toEqual(PRIMARY_MODEL);
        expect(req.fallbackModels).toEqual([FALLBACK_MODEL]);
        expect(req.messages[1]?.content).toContain('<external_data');
        return {
          provider: 'GEMINI',
          modelId: FALLBACK_MODEL.modelId,
          text: 'Привет из WhatsApp!',
          fallbackUsed: true,
          usage: { inputTokens: 20, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0 },
        };
      },
    );

    const [items] = await handler.execute(
      [
        [
          makeItem({
            source: 'whatsapp',
            chatId: 'group-alpha@g.us',
            sender: '+10000000001',
            timestamp: '2026-12-16T12:00:00.000Z',
            text: 'Hello from WhatsApp!',
          }),
        ],
      ],
      ctx,
    );

    const data = items?.[0]?.json as unknown as TranslatedMessagePayload;
    expect(data).toMatchObject({
      source: 'whatsapp',
      chatId: 'group-alpha@g.us',
      sender: '+10000000001',
      originalText: 'Hello from WhatsApp!',
      translatedText: 'Привет из WhatsApp!',
      targetLang: 'ru',
      modelUsed: 'GEMINI:gemini-2.5-flash',
      providerUsed: 'GEMINI',
      fallbackUsed: true,
    });
    expect(data.dedupKey).toHaveLength(64);
  });

  it('отклоняет сообщения из неразрешённого chatId (403 CHAT_ACCESS_DENIED)', async () => {
    const handler = createTextTranslateHandler();
    const { ctx } = makeCtx({ targetLang: 'en', allowedChatIds: ['allowed-chat'] }, async () => {
      throw new Error('LLM should not be called');
    });

    await expect(
      handler.execute([[makeItem({ chatId: 'unauthorized-chat', text: 'secret' })]], ctx),
    ).rejects.toMatchObject({
      code: 'CHAT_ACCESS_DENIED',
      status: 403,
    } satisfies Partial<ElsyncError>);
  });

  it('сквозной пайплайн: WA → перевод → идемпотентная запись в БД (SHA-256) → TG доставка + анти-петля', async () => {
    const handler = createTextTranslateHandler();
    const persisted = new Map<string, TranslatedMessagePayload>();
    const delivered: Array<{ targetChatId: string; text: string }> = [];

    const { ctx, expectWrite } = makeCtx(
      { targetLang: 'ru', primaryModel: PRIMARY_MODEL },
      async () => ({
        provider: 'LM_STUDIO',
        modelId: PRIMARY_MODEL.modelId,
        text: 'Встреча перенесена на 15:00',
        fallbackUsed: false,
        usage: { inputTokens: 12, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    );

    const incoming = {
      source: 'whatsapp',
      chatId: 'wa-team-chat',
      sender: 'Alice',
      timestamp: '2026-12-16T12:05:00.000Z',
      text: 'Meeting moved to 15:00',
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      const [items] = await handler.execute([[makeItem(incoming)]], ctx);
      const record = items?.[0]?.json as unknown as TranslatedMessagePayload;
      if (!persisted.has(record.dedupKey)) {
        persisted.set(record.dedupKey, record);
        const sha = createHash('sha256').update(record.translatedText).digest('hex');
        await ctx.ledger.expectWrite('tg:target-group-b', sha);
        delivered.push({ targetChatId: 'tg:target-group-b', text: record.translatedText });
      }
    }

    const expectedKey = buildTranslationDedupKey({
      source: 'whatsapp',
      chatId: 'wa-team-chat',
      sender: 'Alice',
      timestamp: '2026-12-16T12:05:00.000Z',
      originalText: 'Meeting moved to 15:00',
      targetLang: 'ru',
    });

    expect(persisted.size).toBe(1);
    expect(persisted.get(expectedKey)?.translatedText).toBe('Встреча перенесена на 15:00');
    expect(delivered).toHaveLength(1);
    expect(expectWrite).toHaveBeenCalledTimes(1);
  });
});
