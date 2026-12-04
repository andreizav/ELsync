import { describe, expect, it } from 'vitest';
import {
  ChatCardSchema,
  ChatMessageSchema,
  ChatThreadSchema,
  ChatWorkStateSchema,
  CreateChatThreadRequestSchema,
  CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
  DraftPromptSchema,
  PostChatMessageRequestSchema,
  PostChatMessageResponseSchema,
  UpdateChatThreadRequestSchema,
  parseChatAccessCommand,
} from './chat.js';

const THREAD_ID = '01937a5e-0001-7000-8000-000000000001';
const PROVIDER_ID = '01937a5e-0002-7000-8000-000000000002';
const FOLDER_ID = '01937a5e-0003-7000-8000-000000000003';
const TS = '2026-11-29T10:00:00.000Z';

const thread = {
  id: THREAD_ID,
  tenantId: 'local',
  title: 'Архитектура ч/б рутины',
  target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'model-from-provider-list' },
  createdAt: TS,
  updatedAt: TS,
};

describe('ChatThreadSchema', () => {
  it('принимает тред с провайдером и с CLI-агентом без modelId', () => {
    expect(ChatThreadSchema.safeParse(thread).success).toBe(true);
    expect(
      ChatThreadSchema.safeParse({ ...thread, target: { type: 'cli', agent: 'claude_cli' } })
        .success,
    ).toBe(true);
  });

  it.each([
    ['V3-11b: режима чата больше нет', { mode: 'CHAT_ONLY' }],
    ['V3-11b: задачи FILE_WRITE у треда нет', { worktreeJobId: PROVIDER_ID }],
    ['провайдер без modelId', { target: { type: 'provider', providerId: PROVIDER_ID } }],
    ['неизвестный CLI', { target: { type: 'cli', agent: 'codex_cli' } }],
    ['пустой заголовок', { title: '   ' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(ChatThreadSchema.safeParse({ ...thread, ...overrides }).success).toBe(false);
  });
});

describe('запросы чата', () => {
  it('V3-11b: тред создаётся без режима, поле mode отклоняется', () => {
    expect(CreateChatThreadRequestSchema.parse({ target: thread.target })).toEqual({
      target: thread.target,
    });
    expect(
      CreateChatThreadRequestSchema.safeParse({ target: thread.target, mode: 'FILE_WRITE' })
        .success,
    ).toBe(false);
  });

  it('PATCH: смена модели; режим и пустой PATCH отклоняются', () => {
    expect(UpdateChatThreadRequestSchema.safeParse({ mode: 'CHAT_ONLY' }).success).toBe(false);
    expect(UpdateChatThreadRequestSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateChatThreadRequestSchema.safeParse({ target: { type: 'cli', agent: 'gemini_cli' } })
        .success,
    ).toBe(true);
  });

  it('сообщение: текст обрезается, inputMode по умолчанию text, голос допустим', () => {
    expect(PostChatMessageRequestSchema.parse({ text: '  привет ' })).toEqual({
      text: 'привет',
      inputMode: 'text',
    });
    expect(PostChatMessageRequestSchema.safeParse({ text: 'x', inputMode: 'voice' }).success).toBe(
      true,
    );
    expect(PostChatMessageRequestSchema.safeParse({ text: '   ' }).success).toBe(false);
  });

  it('V3-11b: вложения — текст, не больше 5 файлов и 256 КБ суммарно', () => {
    const doc = { name: 'plan.md', mimeType: 'text/markdown', sizeBytes: 10, text: '# План' };
    expect(
      PostChatMessageRequestSchema.safeParse({ text: 'разбери', attachments: [doc] }).success,
    ).toBe(true);
    expect(
      PostChatMessageRequestSchema.safeParse({
        text: 'x',
        attachments: Array.from({ length: 6 }, () => doc),
      }).success,
    ).toBe(false);
    const big = { ...doc, text: 'я'.repeat(CHAT_ATTACHMENT_MAX_TOTAL_BYTES / 2 + 1) };
    expect(PostChatMessageRequestSchema.safeParse({ text: 'x', attachments: [big] }).success).toBe(
      false,
    );
  });
});

describe('DraftPromptSchema', () => {
  const routineDraft = {
    goal: 'ROUTINE',
    title: 'Ч/б копии фото',
    text: 'Возьми фото из папки Drive и сохрани ч/б копии в соседнюю папку',
    folderId: FOLDER_ID,
    executionMode: 'auto',
  };

  it('принимает черновик рутины и черновик элемента с видом', () => {
    expect(DraftPromptSchema.safeParse(routineDraft).success).toBe(true);
    expect(
      DraftPromptSchema.safeParse({
        goal: 'ELEMENT',
        title: 'Источник Telegram',
        text: 'Создай источник сообщений Telegram-бота',
        elementKind: 'SOURCE',
        toggles: { reactive: true },
      }).success,
    ).toBe(true);
  });

  it.each([
    ['ELEMENT без elementKind', { goal: 'ELEMENT', folderId: undefined, executionMode: undefined }],
    ['ELEMENT с папкой', { goal: 'ELEMENT', elementKind: 'SOURCE', executionMode: undefined }],
    ['ROUTINE с elementKind', { elementKind: 'MANIPULATOR' }],
    ['ROUTINE с toggles', { toggles: { reactive: true } }],
    ['неизвестная цель', { goal: 'SETTING' }],
    ['текст длиннее AgentPrompt', { text: 'x'.repeat(20_001) }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(DraftPromptSchema.safeParse({ ...routineDraft, ...overrides }).success).toBe(false);
  });
});

describe('ChatMessageSchema', () => {
  const message = {
    id: '01937a5e-0005-7000-8000-000000000005',
    tenantId: 'local',
    threadId: THREAD_ID,
    role: 'assistant',
    content: 'Предлагаю такой промпт:',
    createdAt: TS,
  };
  const attachments = [{ name: 'a.txt', mimeType: 'text/plain', sizeBytes: 1, text: 'a' }];

  it('ответ assistant несёт draftPrompt и tokenUsageId; fileDiff больше нет (V3-11b)', () => {
    expect(
      ChatMessageSchema.safeParse({
        ...message,
        draftPrompt: { goal: 'ELEMENT', title: 'T', text: 'x', elementKind: 'RECEIVER' },
        tokenUsageId: '01937a5e-0006-7000-8000-000000000006',
      }).success,
    ).toBe(true);
    expect(ChatMessageSchema.safeParse({ ...message, fileDiff: {} }).success).toBe(false);
  });

  it('вложения — только у реплик user; у user/system нет draftPrompt', () => {
    expect(ChatMessageSchema.safeParse({ ...message, role: 'user' }).success).toBe(true);
    expect(ChatMessageSchema.safeParse({ ...message, role: 'user', attachments }).success).toBe(
      true,
    );
    expect(ChatMessageSchema.safeParse({ ...message, attachments }).success).toBe(false);
    expect(
      ChatMessageSchema.safeParse({
        ...message,
        role: 'system',
        draftPrompt: { goal: 'ELEMENT', title: 'T', text: 'x', elementKind: 'RECEIVER' },
      }).success,
    ).toBe(false);
  });
});

describe('parseChatAccessCommand', () => {
  it('распознаёт /work и /read целым сообщением, без учёта регистра и пробелов', () => {
    expect(parseChatAccessCommand('/work')).toBe('work');
    expect(parseChatAccessCommand('  /WORK \n')).toBe('work');
    expect(parseChatAccessCommand('/read')).toBe('read');
  });

  it('прочий текст и команды с аргументами — не переключение', () => {
    expect(parseChatAccessCommand('/work сделай')).toBeNull();
    expect(parseChatAccessCommand('work')).toBeNull();
    expect(parseChatAccessCommand('/deploy')).toBeNull();
  });
});

describe('режим доступа и WORK-сессия', () => {
  it('PATCH треда принимает только accessMode', () => {
    expect(UpdateChatThreadRequestSchema.safeParse({ accessMode: 'work' }).success).toBe(true);
    expect(UpdateChatThreadRequestSchema.safeParse({ accessMode: 'write' }).success).toBe(false);
  });

  it('ответ на /work и /read — без реплик, только тред', () => {
    expect(PostChatMessageResponseSchema.safeParse({ thread }).success).toBe(true);
  });

  it('состояние WORK-сессии: ветка, дифф и превью; null — ветки нет', () => {
    const session = {
      threadId: THREAD_ID,
      jobId: FOLDER_ID,
      branch: 'feat/chat-fix-button',
      status: 'READY_FOR_REVIEW',
      filesChanged: 2,
      additions: 10,
      deletions: 3,
      previewStatus: 'running',
      previewUrl: `/preview/${FOLDER_ID}/`,
      previewError: null,
    };
    expect(ChatWorkStateSchema.safeParse({ threadId: THREAD_ID, session }).success).toBe(true);
    expect(ChatWorkStateSchema.safeParse({ threadId: THREAD_ID, session: null }).success).toBe(
      true,
    );
  });

  it('карточка work_change и work_prompt в ответе ассистента + роли canRoleUseChatWork', async () => {
    const { canRoleUseChatWork } = await import('./agent.js');
    expect(canRoleUseChatWork('OWNER')).toBe(true);
    expect(canRoleUseChatWork('ADMIN')).toBe(true);
    expect(canRoleUseChatWork('CONSOLE_RESTRICTED')).toBe(false);
    expect(canRoleUseChatWork('CHILD_SOURCE_ONLY')).toBe(false);

    const card = {
      type: 'work_change',
      jobId: FOLDER_ID,
      branch: 'feat/chat-x',
      filesChanged: 1,
      additions: 1,
      deletions: 0,
    };
    expect(ChatCardSchema.safeParse(card).success).toBe(true);

    const workPromptCard = {
      type: 'work_prompt',
      title: 'Добавить индикатор статуса',
      tasks: ['Обновить компонент шапки', 'Добавить тест'],
      prompt: 'Внеси правки в компонент шапки и добавь unit-тест.',
    };
    expect(ChatCardSchema.safeParse(workPromptCard).success).toBe(true);
    expect(ChatCardSchema.safeParse({ ...workPromptCard, tasks: [] }).success).toBe(false);
  });
});
