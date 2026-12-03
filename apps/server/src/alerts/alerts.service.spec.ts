import type { Role } from '@elsync/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../auth/auth.types.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { LlmGateway } from '../elements/element-handler.js';
import type { ElementRegistry } from '../elements/element-registry.service.js';
import type { RunExecutorService } from '../engine/run-executor.service.js';
import type { RunsQueueService } from '../engine/runs-queue.service.js';
import type { RunsService } from '../engine/runs.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { AlertsService } from './alerts.service.js';

const ALERT_ID = '01937a5e-0001-7000-8000-0000000000a1';
const RUN_ID = '01937a5e-0001-7000-8000-0000000000b1';
const STEP_ID = '01937a5e-0001-7000-8000-0000000000c1';
const ROUTINE_ID = '01937a5e-0001-7000-8000-0000000000d1';
const ORIGIN = {
  tenantId: 'owner',
  namespace: `routine:${ROUTINE_ID}`,
  runId: RUN_ID,
  sourceType: 'manual',
  triggeredAt: '2026-11-29T10:00:00.000Z',
};

function auth(role: Role): AuthContext {
  return {
    mode: 'LOCAL_OWNER',
    user: {
      id: '00000000-0000-4000-8000-0000000000aa',
      tenantId: 'owner',
      role,
      displayName: role,
      email: null,
      isLocalOwner: role === 'OWNER',
    },
    grants: role === 'CONSOLE_RESTRICTED' ? [{ scope: '*', actions: ['view', 'run'] }] : [],
  } as AuthContext;
}

function setup(options: { profile: unknown; llm?: LlmGateway }) {
  const alertRow = {
    id: ALERT_ID,
    workflowRunId: RUN_ID,
    stepId: STEP_ID,
    workflowId: ROUTINE_ID,
    severity: 'error',
    title: 'Ошибка шага',
    message: 'Устройство: — · Аккаунт: — — boom',
    deviceId: null,
    accountId: null,
    actions: ['retry', 'skip_step', 'abort_run'],
    allowFreeText: true,
    status: 'OPEN',
    resolution: null,
    channels: ['ui'],
    run: { origin: ORIGIN },
    step: {
      nodeKey: 'n1',
      inputSnapshotId: null,
      error: { message: 'boom' },
      nodeInstance: { config: { folderId: 'a' }, nodeDefinition: { key: 'test.manip' } },
    },
  };
  const prisma = {
    alert: {
      findFirst: vi.fn(async () => alertRow),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...alertRow,
        ...data,
      })),
    },
    modelProfile: { findUnique: vi.fn(async () => ({ primary: options.profile })) },
    executionSnapshot: { findFirst: vi.fn(async () => null) },
  } as unknown as PrismaService;
  const audit = { record: vi.fn(async () => {}) } as unknown as AuditService;
  const realtime = { publish: vi.fn() } as unknown as RealtimeService;
  const svc = new AlertsService(
    prisma,
    {} as ElementRegistry,
    {} as RunsQueueService,
    {} as RunExecutorService,
    {} as RunsService,
    audit,
    realtime,
    options.llm,
  );
  const applied = vi
    .spyOn(svc, 'applyAction')
    .mockImplementation(async () => ({ status: 'RESOLVED' }) as never);
  return { svc, applied, audit };
}

const llmReturning = (data: unknown): LlmGateway => ({
  complete: vi.fn(async () => ({
    provider: 'OLLAMA' as const,
    modelId: 'qwen-local',
    text: JSON.stringify(data),
    data,
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  })),
});

describe('AlertsService.reply — ИИ-резолвер (U03)', () => {
  it('пустой профиль alert_resolver — только сохраняет текст, модель не вызывается', async () => {
    const llm = llmReturning({ action: 'retry' });
    const { svc, applied } = setup({ profile: null, llm });
    const out = await svc.reply(auth('OWNER'), ALERT_ID, { text: 'повтори' });
    expect(out.status).toBe('OPEN');
    expect(llm.complete).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
  });

  it('решение модели применяется как действие с resolvedBy=ai_resolver', async () => {
    const llm = llmReturning({
      action: 'retry',
      patchConfig: { folderId: 'b' },
      note: 'смена папки',
    });
    const { svc, applied } = setup({
      profile: { providerId: ROUTINE_ID, modelId: 'qwen-local' },
      llm,
    });
    await svc.reply(auth('OWNER'), ALERT_ID, { text: 'папка теперь b' });
    expect(llm.complete).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'alert_resolver', runId: RUN_ID, nodeId: 'n1' }),
    );
    expect(applied).toHaveBeenCalledWith(
      expect.anything(),
      ALERT_ID,
      { action: 'retry', patchConfig: { folderId: 'b' } },
      { resolvedBy: 'ai_resolver', model: 'qwen-local', note: 'смена папки' },
    );
  });

  it('без права edit patchConfig отбрасывается, причина — в note', async () => {
    const llm = llmReturning({ action: 'retry', patchConfig: { folderId: 'b' } });
    const { svc, applied } = setup({ profile: { providerId: ROUTINE_ID, modelId: 'm' }, llm });
    await svc.reply(auth('CONSOLE_RESTRICTED'), ALERT_ID, { text: 'папка b' });
    expect(applied).toHaveBeenCalledWith(
      expect.anything(),
      ALERT_ID,
      { action: 'retry' },
      expect.objectContaining({ note: 'patchConfig отброшен: нет права edit' }),
    );
  });

  it('сбой модели — алерт открыт, в аудите alert.ai_resolver_failed', async () => {
    const llm: LlmGateway = { complete: vi.fn(async () => Promise.reject(new Error('timeout'))) };
    const { svc, applied, audit } = setup({
      profile: { providerId: ROUTINE_ID, modelId: 'm' },
      llm,
    });
    const out = await svc.reply(auth('OWNER'), ALERT_ID, { text: '?' });
    expect(out.status).toBe('OPEN');
    expect(applied).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'alert.ai_resolver_failed',
        details: { reason: 'timeout' },
      }),
    );
  });
});
