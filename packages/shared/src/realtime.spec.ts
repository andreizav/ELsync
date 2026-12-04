import { describe, expect, it } from 'vitest';
import {
  REALTIME_EVENT_ROOMS,
  REALTIME_EVENT_TYPES,
  RealtimeClientEventSchemas,
  RealtimeEventSchemas,
  parseRealtimeEnvelope,
  type RealtimeEnvelope,
  type RealtimeEvents,
} from './realtime.js';

const RUN_ID = '01937a5e-8f00-7c3a-9b1e-2d4c6e8f0a1b';
const WORKFLOW_ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';

describe('RealtimeEvents', () => {
  it('покрывает все события §9 и у каждого есть комнаты', () => {
    expect([...REALTIME_EVENT_TYPES].sort()).toEqual(
      [
        'core.status',
        'tree.changed',
        'workflow.updated',
        'workflow.graph.updated',
        'workflow.run.queued',
        'workflow.run.started',
        'workflow.run.finished',
        'workflow.run.progress',
        'workflow.run.step.updated',
        'workflow.run.step.awaiting_confirm',
        'chat.stream.delta',
        'chat.tool_call',
        'budget.warning',
        'budget.exceeded',
        'ingestion.stats',
        'agent.instruction.updated',
        'subagent.run',
        'alert.created',
        'alert.updated',
        'agent.job.status',
        'agent.message',
        'agent.input_request',
        'agent.gates.result',
        'agent.publish.progress',
        'chat.message',
        'chat.work.updated',
        'usage.updated',
        'server.restarting',
      ].sort(),
    );
    expect(Object.keys(REALTIME_EVENT_ROOMS).sort()).toEqual([...REALTIME_EVENT_TYPES].sort());
  });

  it('V3-07: V2-события routine.*/run.* удалены из карты', () => {
    expect(REALTIME_EVENT_TYPES.some((t) => /^(routine|run)\./.test(t))).toBe(false);
  });

  it('разбирает конверт workflow.run.progress в типизированные данные', () => {
    const progress: RealtimeEvents['workflow.run.progress'] = {
      workflowRunId: RUN_ID,
      status: 'RUNNING',
      itemsTotal: 100,
      itemsDone: 86,
      itemsFailed: 0,
      perNode: { [WORKFLOW_ID]: { done: 86, failed: 0 } },
    };
    const envelope: RealtimeEnvelope<'workflow.run.progress'> = {
      type: 'workflow.run.progress',
      ts: '2026-11-29T10:00:00.000Z',
      tenantId: 'owner',
      data: progress,
    };
    expect(parseRealtimeEnvelope(envelope)).toEqual(envelope);
  });

  it('проверяет data по схеме конкретного события', () => {
    const envelope = {
      type: 'workflow.run.progress',
      ts: '2026-11-29T10:00:00.000Z',
      tenantId: 'owner',
      data: {
        workflowRunId: RUN_ID,
        status: 'RUNNING',
        itemsTotal: -1,
        itemsDone: 0,
        itemsFailed: 0,
        perNode: {},
      },
    };
    expect(() => parseRealtimeEnvelope(envelope)).toThrow();
  });

  it.each([
    [
      'неизвестный тип',
      { type: 'run.deleted', ts: '2026-11-29T10:00:00Z', tenantId: 'local', data: {} },
    ],
    ['без tenantId', { type: 'tree.changed', ts: '2026-11-29T10:00:00Z', data: {} }],
    ['ts не ISO', { type: 'tree.changed', ts: 'now', tenantId: 'local', data: {} }],
  ])('отклоняет конверт: %s', (_name, envelope) => {
    expect(() => parseRealtimeEnvelope(envelope)).toThrow();
  });

  it('usage.updated допускает costUsd = null (цена не задана)', () => {
    const data = {
      provider: 'ANTHROPIC',
      modelId: 'm',
      inputTokens: 10,
      outputTokens: 5,
      costUsd: null,
    };
    expect(RealtimeEventSchemas['usage.updated'].safeParse(data).success).toBe(true);
  });

  it('agent.job.status допускает previewUrl, previewStatus и error', () => {
    const ok = RealtimeEventSchemas['agent.job.status'].safeParse({
      jobId: RUN_ID,
      status: 'READY_FOR_REVIEW',
      previewUrl: `/preview/${RUN_ID}/`,
      previewStatus: 'failed',
      error: 'Preview health check failed',
    });
    expect(ok.success).toBe(true);
  });

  it('подписка только на комнаты workflow/run/job/chat с UUID', () => {
    const { subscribe } = RealtimeClientEventSchemas;
    expect(subscribe.safeParse({ room: `workflow:${WORKFLOW_ID}` }).success).toBe(true);
    expect(subscribe.safeParse({ room: `routine:${WORKFLOW_ID}` }).success).toBe(false);
    expect(subscribe.safeParse({ room: `run:${RUN_ID}` }).success).toBe(true);
    expect(subscribe.safeParse({ room: `chat:${RUN_ID}` }).success).toBe(true);
    expect(subscribe.safeParse({ room: 'tenant:local' }).success).toBe(false);
    expect(subscribe.safeParse({ room: 'run:*' }).success).toBe(false);
  });
});
