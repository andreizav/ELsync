import { describe, expect, it } from 'vitest';
import {
  AGENT_V3_PATH_ALLOWLIST,
  AgentJobKindSchema,
  agentBranchName,
  agentJobKindToV3,
  agentPathAllowlist,
  worktreeKindToV3,
} from './agent.js';
import {
  ChatCardSchema,
  ChatMessageSchema,
  ChatScopeTypeSchema,
  chatScopeTypeToV3,
} from './chat.js';
import { CreateAgentInstructionRequestV3Schema } from './instructions.js';
import {
  ARTIFACT_PATH_FORBIDDEN,
  ActionInvokeRequestSchema,
  ActionInvokeResponseSchema,
  findForbiddenArtifactPaths,
} from './mcp.js';
import { RagPayloadSchema } from './memory.js';
import {
  REALTIME_V3_EVENT_ROOMS,
  RealtimeEventSchemasV3,
  parseRealtimeEnvelopeV3,
} from './realtime.js';
import {
  DeliveryReceiptSchema,
  ExecutionSnapshotViewSchema,
  WorkflowRunSchema,
  WorkflowRunStepSchema,
  canDeleteSourceAfter,
} from './run.js';

const ID = '01937a5e-0001-7000-8000-000000000001';
const ID2 = '01937a5e-0002-7000-8000-000000000002';
const TS = '2026-12-01T09:00:00.000Z';
const SHA = 'ab'.repeat(32);

describe('run.ts V3: WorkflowRun, WorkflowRunStep, DeliveryReceipt', () => {
  it('WorkflowRun с V3-origin и triggerNodeId', () => {
    const run = WorkflowRunSchema.parse({
      id: ID,
      tenantId: 'owner',
      workflowId: ID2,
      workflowVersionId: ID2,
      status: 'RUNNING',
      target: 'MAIN',
      previewJobId: null,
      triggerType: 'webhook',
      triggerNodeId: ID2,
      priority: 0,
      origin: {
        tenantId: 'owner',
        namespace: `workflow:${ID2}`,
        workflowRunId: ID,
        triggerType: 'webhook',
        triggeredAt: TS,
      },
      itemsTotal: null,
      itemsDone: 0,
      itemsFailed: 0,
      itemsSkipped: 0,
      reprocess: false,
      queuedAt: TS,
      startedAt: TS,
      finishedAt: null,
      error: null,
    });
    expect(run.triggerType).toBe('webhook');
    expect(
      WorkflowRunStepSchema.safeParse({
        id: ID,
        workflowRunId: ID,
        rootItemId: ID2,
        itemKey: 'k',
        itemLabel: 'a.jpg',
        nodeId: ID2,
        status: 'SUCCEEDED',
        attempt: 1,
        inputSnapshotId: null,
        outputSnapshotId: ID,
        error: null,
        startedAt: TS,
        finishedAt: TS,
        durationMs: 12,
      }).success,
    ).toBe(true);
    expect(
      ExecutionSnapshotViewSchema.parse({
        id: ID,
        workflowRunId: ID,
        nodeId: ID2,
        items: [{ json: { text: 'x' } }],
        truncated: false,
        itemsBytes: 14,
        createdAt: TS,
      }).items,
    ).toHaveLength(1);
  });

  it('DeliveryReceipt: verified-файл требует sha256; Verify-Before-Delete', () => {
    const receipt = DeliveryReceiptSchema.parse({
      itemId: ID,
      ref: 'gdrive:1AbC',
      sha256: SHA,
      verified: true,
      provider: 'gdrive',
      deliveredAt: TS,
    });
    expect(canDeleteSourceAfter(receipt, SHA)).toBe(true);
    expect(canDeleteSourceAfter(receipt, 'cd'.repeat(32))).toBe(false);
    expect(canDeleteSourceAfter({ ...receipt, verified: false }, SHA)).toBe(false);
    const { sha256: _sha, ...noSha } = receipt;
    expect(DeliveryReceiptSchema.safeParse(noSha).success).toBe(false);
    expect(DeliveryReceiptSchema.safeParse({ ...noSha, provider: 'ui' }).success).toBe(true);
  });
});

describe('chat.ts V3: scope пульта, карточки, toolCalls, draftWorkflow', () => {
  it('scope V2 → V3', () => {
    expect(ChatScopeTypeSchema.options.map(chatScopeTypeToV3)).toEqual([
      'PROJECT',
      'WORKFLOW',
      'NODE',
    ]);
  });

  it('карточки ленты и плашки субагентов в сообщении ассистента', () => {
    const message = ChatMessageSchema.parse({
      id: ID,
      tenantId: 'owner',
      threadId: ID2,
      role: 'assistant',
      content: 'Готово',
      status: 'COMPLETED',
      cards: [
        { type: 'run', workflowRunId: ID },
        { type: 'memory_hits', hits: [{ pointId: 'p1', title: 'Счёт', rawEntryIds: [ID2] }] },
      ],
      toolCalls: [{ tool: 'search_memory', tier: 1, status: 'ok', durationMs: 40 }],
      draftWorkflow: { schemaVersion: 2, nodes: [], edges: [] },
      createdAt: TS,
    });
    expect(message.cards).toHaveLength(2);
    expect(
      ChatCardSchema.safeParse({
        type: 'memory_hits',
        hits: [{ pointId: 'p', title: 't', rawEntryIds: [] }],
      }).success,
    ).toBe(false);
  });

  it('draftWorkflow и toolCalls — только у assistant', () => {
    const result = ChatMessageSchema.safeParse({
      id: ID,
      tenantId: 'owner',
      threadId: ID2,
      role: 'user',
      content: 'x',
      toolCalls: [],
      createdAt: TS,
    });
    expect(result.success).toBe(false);
  });

  it('инструкция V3: scopeId обязателен для WORKFLOW/NODE, namespace по умолчанию', () => {
    expect(
      CreateAgentInstructionRequestV3Schema.safeParse({
        scopeType: 'WORKFLOW',
        promptText: 'x',
        targetOrchestrator: 'claude_cli',
      }).success,
    ).toBe(false);
    expect(
      CreateAgentInstructionRequestV3Schema.parse({
        scopeType: 'PROJECT',
        promptText: 'x',
        targetOrchestrator: 'claude_cli',
      }).namespace,
    ).toBe('default');
  });
});

describe('agent.ts V3', () => {
  it('виды задач и worktree V2 → V3', () => {
    expect(AgentJobKindSchema.options.map(agentJobKindToV3)).toEqual([
      'CREATE_WORKFLOW',
      'EDIT_WORKFLOW',
      'EDIT_NODE',
      'CREATE_NODE',
      'ADD_SETTING',
      'CHAT_FILE_WRITE',
      'CHAT_WORK',
    ]);
    expect(worktreeKindToV3('ELEMENT')).toBe('NODE');
    expect(agentBranchName('NODE', 'image.grayscale.action')).toBe(
      'feat/node-image.grayscale.action',
    );
    expect(agentBranchName('WORKFLOW', 'Ч/б фото bw')).toBe('feat/workflow-bw');
  });

  it('allowlist V3-08: только V3-пути (без elements/** и skills/routines/**); CHAT_FILE_WRITE без кода', () => {
    for (const kind of ['CREATE_NODE', 'CREATE_ELEMENT'] as const) {
      const list = agentPathAllowlist(kind);
      for (const p of AGENT_V3_PATH_ALLOWLIST) expect(list).toContain(p);
      expect(list).not.toContain('apps/server/src/elements/**');
      expect(list).not.toContain('.claude/skills/routines/**');
      expect(new Set(list).size).toBe(list.length);
    }
    expect(agentPathAllowlist('CHAT_FILE_WRITE')).not.toContain('apps/server/src/nodes/**');
  });
});

describe('memory.ts V3: payload elsync_rag_v1', () => {
  const base = {
    tenant_id: 'owner',
    namespace: 'default',
    kind: 'key_fact',
    source_kind: 'telegram',
    raw_entry_ids: [ID],
    text: 'Счёт 12 400 ₽ до 05.12',
    fact_type: 'invoice',
    amount: 12400,
    currency: 'RUB',
    due_at: '2026-12-05T00:00:00.000Z',
    period_from: TS,
    period_to: TS,
    lang: 'ru',
    created_at: TS,
  };

  it('факт с обратной ссылкой на Tier 2', () => {
    expect(RagPayloadSchema.parse(base).raw_entry_ids).toEqual([ID]);
  });

  it.each([
    ['без raw_entry_ids', { raw_entry_ids: [] }],
    ['поля факта у summary', { kind: 'rolling_summary' }],
    [
      'dossier без contact_id',
      {
        kind: 'dossier',
        fact_type: undefined,
        amount: undefined,
        currency: undefined,
        due_at: undefined,
      },
    ],
    ['перевёрнутый период', { period_from: '2026-12-02T00:00:00.000Z' }],
  ])('отклоняет: %s', (_n, patch) => {
    expect(RagPayloadSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });
});

describe('mcp.ts V3: вызов Action и правило артефактов', () => {
  it('находит file:// и binary во входе внешнего клиента', () => {
    expect(
      findForbiddenArtifactPaths({
        items: [{ json: { a: 'FILE:///etc/passwd', b: ['ok'] } }, { binary: {} }],
      }),
    ).toEqual(['$.items[0].json.a', '$.items[1].binary']);
    expect(findForbiddenArtifactPaths({ json: { url: 'https://x' } })).toEqual([]);
  });

  it('invoke: items или artifactIds; file:// → ARTIFACT_PATH_FORBIDDEN', () => {
    expect(ActionInvokeRequestSchema.safeParse({ items: [{ json: { x: 1 } }] }).success).toBe(true);
    expect(ActionInvokeRequestSchema.safeParse({ artifactIds: [ID] }).success).toBe(true);
    expect(ActionInvokeRequestSchema.safeParse({}).success).toBe(false);
    const forbidden = ActionInvokeRequestSchema.safeParse({
      items: [{ json: { path: 'file:///var/elsync/artifacts/a.png' } }],
    });
    const issue = forbidden.error?.issues[0];
    expect(issue && 'params' in issue ? issue.params : undefined).toEqual({
      code: ARTIFACT_PATH_FORBIDDEN,
    });
    expect(
      ActionInvokeResponseSchema.safeParse({
        invocationId: ID,
        outputs: [[{ json: {} }]],
        durationMs: 3,
      }).success,
    ).toBe(true);
    expect(ActionInvokeResponseSchema.safeParse({ jobId: ID }).success).toBe(true);
  });
});

describe('realtime.ts V3: события workflow.*', () => {
  it('у каждого события есть комнаты', () => {
    expect(Object.keys(REALTIME_V3_EVENT_ROOMS).sort()).toEqual(
      Object.keys(RealtimeEventSchemasV3).sort(),
    );
  });

  it('разбирает конверт workflow.run.progress и отклоняет чужой тип', () => {
    const env = parseRealtimeEnvelopeV3({
      type: 'workflow.run.progress',
      ts: TS,
      tenantId: 'owner',
      data: {
        workflowRunId: ID,
        status: 'RUNNING',
        itemsTotal: 10,
        itemsDone: 3,
        itemsFailed: 0,
        perNode: {},
      },
    });
    expect(env.type).toBe('workflow.run.progress');
    expect(() =>
      parseRealtimeEnvelopeV3({ type: 'run.progress', ts: TS, tenantId: 'owner', data: {} }),
    ).toThrow();
  });
});
