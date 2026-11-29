import { describe, expect, it } from 'vitest';
import {
  ChatMessageSchema,
  ChatThreadSchema,
  CreateChatThreadRequestSchema,
  DraftPromptSchema,
  PostChatMessageRequestSchema,
  UpdateChatThreadRequestSchema,
} from './chat.js';

const THREAD_ID = '01937a5e-0001-7000-8000-000000000001';
const PROVIDER_ID = '01937a5e-0002-7000-8000-000000000002';
const FOLDER_ID = '01937a5e-0003-7000-8000-000000000003';
const JOB_ID = '01937a5e-0004-7000-8000-000000000004';
const TS = '2026-11-29T10:00:00.000Z';

const thread = {
  id: THREAD_ID,
  tenantId: 'local',
  title: 'Архитектура ч/б рутины',
  mode: 'CHAT_ONLY',
  target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'model-from-provider-list' },
  createdAt: TS,
  updatedAt: TS,
};

describe('ChatThreadSchema', () => {
  it('принимает CHAT_ONLY с провайдером и FILE_WRITE с CLI-агентом без modelId', () => {
    expect(ChatThreadSchema.safeParse(thread).success).toBe(true);
    expect(
      ChatThreadSchema.safeParse({
        ...thread,
        mode: 'FILE_WRITE',
        target: { type: 'cli', agent: 'claude_cli' },
        worktreeJobId: JOB_ID,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['FILE_WRITE через провайдера', { mode: 'FILE_WRITE' }],
    ['неизвестный режим', { mode: 'READ_WRITE' }],
    ['провайдер без modelId', { target: { type: 'provider', providerId: PROVIDER_ID } }],
    ['неизвестный CLI', { target: { type: 'cli', agent: 'codex_cli' } }],
    ['пустой заголовок', { title: '   ' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(ChatThreadSchema.safeParse({ ...thread, ...overrides }).success).toBe(false);
  });
});

describe('запросы чата', () => {
  it('новый тред по умолчанию в режиме CHAT_ONLY (read-only)', () => {
    const parsed = CreateChatThreadRequestSchema.parse({ target: thread.target });
    expect(parsed.mode).toBe('CHAT_ONLY');
  });

  it('переключение в FILE_WRITE с провайдером отклоняется, пустой PATCH — тоже', () => {
    expect(
      UpdateChatThreadRequestSchema.safeParse({ mode: 'FILE_WRITE', target: thread.target })
        .success,
    ).toBe(false);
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
  const fileDiff = {
    jobId: JOB_ID,
    branch: 'feat/chat-skill-telegram',
    baseCommit: 'abc1234',
    headCommit: 'def5678',
    files: [
      {
        path: '.claude/skills/core/telegram/SKILL.md',
        status: 'added',
        additions: 40,
        deletions: 0,
        outsideAllowlist: false,
      },
    ],
    truncated: false,
  };

  it('ответ assistant несёт draftPrompt, fileDiff и tokenUsageId', () => {
    expect(
      ChatMessageSchema.safeParse({
        ...message,
        draftPrompt: { goal: 'ELEMENT', title: 'T', text: 'x', elementKind: 'RECEIVER' },
        fileDiff,
        tokenUsageId: '01937a5e-0006-7000-8000-000000000006',
      }).success,
    ).toBe(true);
  });

  it('у сообщений user/system нет draftPrompt и fileDiff', () => {
    expect(ChatMessageSchema.safeParse({ ...message, role: 'user' }).success).toBe(true);
    expect(ChatMessageSchema.safeParse({ ...message, role: 'user', fileDiff }).success).toBe(false);
    expect(
      ChatMessageSchema.safeParse({
        ...message,
        role: 'system',
        draftPrompt: { goal: 'ELEMENT', title: 'T', text: 'x', elementKind: 'RECEIVER' },
      }).success,
    ).toBe(false);
  });
});
