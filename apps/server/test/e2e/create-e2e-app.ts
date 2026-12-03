import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AI_WORKER_FETCH } from '../../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../../src/app/app.module.js';
import { configureApp } from '../../src/app/configure-app.js';
import { GOOGLE_DRIVE_TRANSPORT } from '../../src/integrations/google/google-drive.service.js';
import { GOOGLE_OAUTH_TRANSPORT } from '../../src/integrations/google/google-oauth.service.js';
import { createLogger } from '../../src/logging/logger.js';
import { PinoNestLogger } from '../../src/logging/pino-nest-logger.js';
import { EMBEDDING_DIM } from '../../src/memory/memory.service.js';
import {
  PREVIEW_COMMAND_RUNNER,
  PREVIEW_SPAWN_FN,
  type PreviewCommandRunner,
  type PreviewSpawnFn,
} from '../../src/preview/preview-build.js';
import { LLM_HTTP_FETCH } from '../../src/usage/llm-gateway.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  type WorktreeCommandRunner,
} from '../../src/worktrees/worktree.service.js';
import { createFakeDrive, fakeOAuthTransport } from './fake-google.js';

const SERVER_DIR = fileURLToPath(new URL('../../', import.meta.url));
const PREVIEW_ENTRY = fileURLToPath(new URL('./preview-server.ts', import.meta.url));
const REGISTER_SWC = fileURLToPath(new URL('./register-swc.mjs', import.meta.url));

/** Эмбеддинги ai-worker: детерминированный единичный вектор (индексация опыта при публикации). */
const fakeAiWorkerFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith('/health')) return Response.json({ status: 'ok' });
  const { texts } = JSON.parse(String(init?.body ?? '{"texts":[]}')) as { texts: string[] };
  return Response.json({
    vectors: texts.map((text) =>
      Array.from({ length: EMBEDDING_DIM }, (_, i) => (i === text.length % EMBEDDING_DIM ? 1 : 0)),
    ),
    model: 'intfloat/multilingual-e5-base',
    dim: EMBEDDING_DIM,
  });
};

/** Папка «Входящие» из seed — её подставляет черновик рутины в ответе чата. */
const INBOX_FOLDER_ID = '00000000-0000-4000-8000-000000000003';

/**
 * Anthropic Messages API для Чата проекта (CHAT_ONLY): список моделей провайдера и ответ
 * `{ reply, draftPrompt }` — черновик элемента, если в запросе есть «элемент», иначе рутины.
 */
const fakeAnthropicFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith('/v1/models')) {
    return Response.json({ data: [{ id: 'claude-e2e', display_name: 'Claude E2E' }] });
  }
  if (url.endsWith('/v1/messages')) {
    const body = String(init?.body ?? '');
    const wantsElement = /элемент/i.test(body.slice(body.lastIndexOf('"role":"user"')));
    const draftPrompt = wantsElement
      ? {
          goal: 'ELEMENT',
          title: 'Источник Telegram',
          text: 'Создай источник сообщений Telegram-бота',
          elementKind: 'SOURCE',
        }
      : {
          goal: 'ROUTINE',
          title: 'Ч/б копии фото',
          text: 'Бери новые фото из папки Drive и сохраняй ч/б копии в соседнюю папку',
          folderId: INBOX_FOLDER_ID,
          executionMode: 'auto',
        };
    const text = JSON.stringify({ reply: 'Предлагаю такой промпт:', draftPrompt });
    // V3-18: чат пульта зовёт модель потоком — отдаём SSE кусками по 16 символов.
    if ((JSON.parse(body) as { stream?: unknown }).stream === true) {
      const pieces: string[] = [];
      for (let i = 0; i < text.length; i += 16) pieces.push(text.slice(i, i + 16));
      const events = [
        { type: 'message_start', message: { usage: { input_tokens: 120, output_tokens: 1 } } },
        ...pieces.map((t) => ({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: t },
        })),
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 40 } },
      ];
      return new Response(
        events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text }],
      usage: { input_tokens: 120, output_tokens: 40 },
    });
  }
  return new Response('not found', { status: 404 });
};

/** Гейты worktree в e2e не собирают монорепо заново: проверяется поток, а не сборка. */
const passingGates: WorktreeCommandRunner = {
  async runGateStep() {
    return { ok: true, durationMs: 1 };
  },
};

/** Сборка превью не нужна: превью запускается из исходников (preview-server.ts). */
const skipPreviewBuild: PreviewCommandRunner = {
  async run() {
    return { ok: true };
  },
};

/** Превью — настоящий второй сервер (ELSYNC_MODE=preview) на тех же PostgreSQL/Redis/Qdrant. */
const spawnE2ePreview: PreviewSpawnFn = ({ env }) =>
  spawn(
    process.execPath,
    ['--conditions=@elsync/source', '--import', REGISTER_SWC, PREVIEW_ENTRY],
    {
      cwd: SERVER_DIR,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );

/** Nest-приложение e2e: настоящий AppModule, подменены только внешние системы. */
export async function createE2eApp(mode: 'main' | 'preview'): Promise<INestApplication> {
  const drive = await createFakeDrive();
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AI_WORKER_FETCH)
    .useValue(fakeAiWorkerFetch)
    .overrideProvider(LLM_HTTP_FETCH)
    .useValue(fakeAnthropicFetch)
    .overrideProvider(WORKTREE_COMMAND_RUNNER)
    .useValue(passingGates)
    .overrideProvider(GOOGLE_DRIVE_TRANSPORT)
    .useValue(drive.transport)
    .overrideProvider(GOOGLE_OAUTH_TRANSPORT)
    .useValue(fakeOAuthTransport);
  if (mode === 'main') {
    builder = builder
      .overrideProvider(PREVIEW_SPAWN_FN)
      .useValue(spawnE2ePreview)
      .overrideProvider(PREVIEW_COMMAND_RUNNER)
      .useValue(skipPreviewBuild);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({
    logger: new PinoNestLogger(createLogger({ name: `elsync-e2e-${mode}` })),
  });
  configureApp(app);
  // Без enableShutdownHooks: Nest повторно шлёт сигнал после close и не даёт убрать временную БД.
  return app;
}
