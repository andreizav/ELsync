import {
  AgentGatesResultSchema,
  AgentInstructionListResponseSchema,
  AgentInstructionLogResponseSchema,
  AiProviderSchema,
  AlertSchema,
  ChatMessageSchema,
  ChatThreadSchema,
  CliAgentViewSchema,
  DeviceSchema,
  ExperienceSearchResponseSchema,
  GoogleAccountViewSchema,
  HealthResponseSchema,
  MeResponseSchema,
  LocalProviderDiscoverySchema,
  ModelPriceViewSchema,
  ModelProfileSchema,
  PublicationViewSchema,
  ExecutionSnapshotViewSchema,
  RunStepViewSchema,
  RunViewSchema,
  SettingDefinitionSchema,
  SettingValueViewSchema,
  SubagentRunSchema,
  TokenBudgetListResponseSchema,
  UsageSummaryResponseSchema,
  UserInputRequestSchema,
  type AgentGatesResult,
  type AgentInstructionLogResponse,
  type AgentInstructionView,
  type AiProvider,
  type PublicationView,
  type Alert,
  type ChatMessage,
  type ChatThread,
  type CliAgentView,
  type Device,
  type ExperienceSearchResponse,
  type GoogleAccountView,
  type HealthResponse,
  type MeResponse,
  type LocalProviderDiscovery,
  type ModelPriceView,
  type ModelProfile,
  type ExecutionSnapshotView,
  type RunStepView,
  type RunView,
  type SettingDefinition,
  type SettingValueView,
  type SubagentRun,
  type TokenBudgetStatus,
  type UsageSummaryResponse,
  type UserInputRequest,
} from '@elsync/shared';
import {
  NODE_BW,
  NODE_RECEIVER,
  NODE_SOURCE,
  ROUTINE_DETAIL,
  ROUTINE_ID,
  RUN_ID,
} from './fixtures';
import { EXECUTION_ITEMS } from './execution-data-fixtures';

/**
 * Реалистичные фикстуры mock-API для `pnpm dev:ui`, `/lab` и `pnpm ui:snap` (V3-01).
 * Каждый объект проходит Zod-схему контракта из `@elsync/shared` при загрузке модуля —
 * расхождение фикстуры и контракта ломает тест, а не скриншот.
 * Расширяются в каждом тикете V3 (ExecutionData, узлы V3, пульт…).
 */

/** Фиксированное «сейчас» стенда: даты фикстур и `ui:snap` детерминированы. */
export const MOCK_NOW = '2026-12-01T09:30:00.000Z';
const TENANT = 'owner';
const DEVICE_ID = '01937a5e-00d0-7000-8000-0000000000d0';
const PROVIDER_ANTHROPIC = '01937a5e-00a1-7000-8000-0000000000a1';
const PROVIDER_LMSTUDIO = '01937a5e-00a2-7000-8000-0000000000a2';
const SECRET_ID = '01937a5e-00b1-7000-8000-0000000000b1';
const THREAD_ID = '01937a5e-00c1-7000-8000-0000000000c1';
export const MOCK_JOB_ID = '01937a5e-00e1-7000-8000-0000000000e1';
const VERSION_ID = ROUTINE_DETAIL.draftVersion?.id ?? '01937a5e-0009-7000-8000-000000000009';

const origin = {
  tenantId: TENANT,
  namespace: `routine:${ROUTINE_ID}`,
  runId: RUN_ID,
  sourceType: 'manual' as const,
  triggeredAt: '2026-12-01T09:00:00.000Z',
  deviceId: DEVICE_ID,
  accountId: 'google:owner@example.com',
};

/** `GET /me` в режиме LOCAL_OWNER (V3-05: tenant `owner`). */
export const MOCK_ME: MeResponse = MeResponseSchema.parse({
  user: {
    id: '00000000-0000-4000-8000-000000000001',
    displayName: 'Владелец',
    email: null,
    role: 'OWNER',
    isLocalOwner: true,
  },
  tenantId: TENANT,
  authMode: 'LOCAL_OWNER',
  isOwner: true,
  actions: ['view', 'run', 'edit', 'approve'],
  grants: [],
});

export const MOCK_HEALTH: HealthResponse = HealthResponseSchema.parse({
  status: 'ok',
  version: '0.1.0-mock',
  gitCommit: 'fbf5cc7',
  publishing: false,
  components: {
    db: { status: 'ok' },
    redis: { status: 'ok' },
    qdrant: { status: 'ok' },
    aiWorker: { status: 'ok' },
    claudeCli: { status: 'degraded', message: 'mock: CLI не установлен' },
    workers: { status: 'ok', alive: 2, busy: 1, role: 'main' },
  },
  processRole: 'main',
});

export const MOCK_RUNS: RunView[] = [
  RunViewSchema.parse({
    id: RUN_ID,
    tenantId: TENANT,
    routineId: ROUTINE_ID,
    routineVersionId: VERSION_ID,
    status: 'PARTIAL',
    target: 'MAIN',
    previewJobId: null,
    triggerType: 'MANUAL',
    triggerId: null,
    priority: 0,
    origin,
    itemsTotal: 3,
    itemsDone: 2,
    itemsFailed: 1,
    itemsSkipped: 0,
    reprocess: false,
    queuedAt: '2026-12-01T09:00:00.000Z',
    startedAt: '2026-12-01T09:00:01.000Z',
    finishedAt: '2026-12-01T09:00:09.000Z',
    error: null,
  }),
];

const ITEMS = [
  { key: 'a'.repeat(64), label: 'IMG_0412.jpg' },
  { key: 'b'.repeat(64), label: 'IMG_0413.jpg' },
  { key: 'c'.repeat(64), label: 'scan-passport.png' },
] as const;
const NODES = [NODE_SOURCE, NODE_BW, NODE_RECEIVER] as const;

function stepId(item: number, node: number): string {
  return `01937a5e-0${item}${node}0-7000-8000-00000000${item}${node}00`;
}
export const MOCK_SNAPSHOT_ID = '01937a5e-00f1-7000-8000-0000000000f1';

export const MOCK_RUN_STEPS: RunStepView[] = ITEMS.flatMap((item, i) =>
  NODES.map((nodeId, n) => {
    const failed = i === 2 && n === 1;
    const skipped = i === 2 && n === 2;
    const startedAt = `2026-12-01T09:00:0${1 + n}.${i}00Z`;
    return RunStepViewSchema.parse({
      id: stepId(i + 1, n + 1),
      runId: RUN_ID,
      runItemId: `01937a5e-0${i + 1}00-7000-8000-0000000${i + 1}0000`,
      itemKey: item.key,
      itemLabel: item.label,
      nodeId,
      status: failed ? 'FAILED' : skipped ? 'SKIPPED' : 'SUCCEEDED',
      attempt: failed ? 2 : 1,
      inputSnapshotId: n > 0 ? MOCK_SNAPSHOT_ID : null,
      outputSnapshotId: failed || skipped ? null : MOCK_SNAPSHOT_ID,
      error: failed
        ? { code: 'IMAGE_DECODE_FAILED', message: 'sharp: неподдерживаемый цветовой профиль CMYK' }
        : null,
      startedAt: skipped ? null : startedAt,
      finishedAt: skipped ? null : `2026-12-01T09:00:0${2 + n}.${i}00Z`,
      durationMs: skipped ? null : 412 + i * 37 + n * 101,
    });
  }),
);

/** V3-13: снапшот шага — батч `INodeExecutionData[]` по портам. */
export const MOCK_SNAPSHOT: ExecutionSnapshotView = ExecutionSnapshotViewSchema.parse({
  id: MOCK_SNAPSHOT_ID,
  workflowRunId: RUN_ID,
  nodeId: NODE_BW,
  items: EXECUTION_ITEMS.slice(0, 3),
  truncated: false,
  itemsBytes: 4_210,
  ports: { main: 3 },
  legacy: false,
  createdAt: '2026-12-01T09:00:03.000Z',
});

export const MOCK_ALERTS: Alert[] = [
  AlertSchema.parse({
    id: '01937a5e-00a9-7000-8000-0000000000a9',
    runId: RUN_ID,
    stepId: stepId(3, 2),
    routineId: ROUTINE_ID,
    origin,
    severity: 'error',
    title: 'Ч/б (sharp): не удалось декодировать scan-passport.png',
    message:
      'sharp: неподдерживаемый цветовой профиль CMYK. Устройство: сервер, аккаунт: google:owner@example.com.',
    actions: ['retry', 'skip_step', 'abort_run'],
    allowFreeText: true,
    status: 'OPEN',
    channels: ['ui'],
  }),
];

export const MOCK_DEVICES: Device[] = [
  DeviceSchema.parse({
    id: DEVICE_ID,
    tenantId: TENANT,
    name: 'Mac mini (сервер)',
    category: 'SERVER',
    status: 'ONLINE',
    capabilities: ['fs.read', 'fs.write', 'stt', 'embed'],
    networkPolicy: 'LOCAL',
    lastSeenAt: MOCK_NOW,
    meta: { os: 'macOS 27', arch: 'arm64' },
  }),
  DeviceSchema.parse({
    id: '01937a5e-00d1-7000-8000-0000000000d1',
    tenantId: TENANT,
    name: 'Внешний HDD «Архив»',
    category: 'EXTERNAL_HDD',
    status: 'OFFLINE',
    capabilities: ['fs.read'],
    networkPolicy: 'LAN_ONLY',
    lastSeenAt: '2026-11-28T18:12:00.000Z',
    meta: {},
  }),
];

const secretMeta = {
  secretId: SECRET_ID,
  label: 'Anthropic API key',
  last4: 'x9Qa',
  masked: '••••x9Qa',
  updatedAt: '2026-11-20T12:00:00.000Z',
};

export const MOCK_PROVIDERS: AiProvider[] = [
  AiProviderSchema.parse({
    id: PROVIDER_ANTHROPIC,
    type: 'ANTHROPIC',
    name: 'Anthropic',
    baseUrl: null,
    enabled: true,
    apiKey: secretMeta,
    lastCheckAt: '2026-12-01T08:00:00.000Z',
    lastCheckOk: true,
  }),
  AiProviderSchema.parse({
    id: PROVIDER_LMSTUDIO,
    type: 'LM_STUDIO',
    name: 'LM Studio (локально)',
    baseUrl: 'http://localhost:1234/v1',
    enabled: true,
    apiKey: null,
    lastCheckAt: '2026-12-01T08:00:00.000Z',
    lastCheckOk: false,
  }),
];

/** Модели облачного провайдера (Anthropic) стенда; у локальных — свои, из автообнаружения. */
export const MOCK_PROVIDER_MODELS = [
  { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', contextWindow: 200_000 },
  { id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5', contextWindow: 200_000 },
];

export const MOCK_LOCAL_DISCOVERY: LocalProviderDiscovery[] = [
  LocalProviderDiscoverySchema.parse({
    type: 'LM_STUDIO',
    baseUrl: 'http://localhost:1234/v1',
    reachable: true,
    models: [
      { id: 'qwen3-coder-30b', displayName: 'Qwen3 Coder 30B', contextWindow: 32_768 },
      { id: 'text-embedding-nomic-embed-text-v1.5' },
    ],
    configuredProviderId: null,
  }),
  LocalProviderDiscoverySchema.parse({
    type: 'OLLAMA',
    baseUrl: 'http://localhost:11434',
    reachable: true,
    models: [{ id: 'llama3.2:3b' }, { id: 'nomic-embed-text' }],
    configuredProviderId: null,
  }),
];

export const MOCK_MODEL_PROFILES: ModelProfile[] = (
  [
    'routine_build',
    'element_runtime',
    'alert_resolver',
    'stt_postprocess',
    'subagent_tier1',
    'subagent_tier2',
  ] as const
).map((purpose, i) =>
  ModelProfileSchema.parse({
    purpose,
    primary:
      i < 3 ? { providerId: PROVIDER_ANTHROPIC, modelId: MOCK_PROVIDER_MODELS[i % 2]?.id } : null,
    fallbacks: i === 0 ? [{ providerId: PROVIDER_LMSTUDIO, modelId: 'qwen3-coder-30b' }] : [],
  }),
);

export const MOCK_MODEL_PRICES: ModelPriceView[] = [
  ModelPriceViewSchema.parse({
    id: '01937a5e-0a01-7000-8000-00000000a001',
    provider: 'ANTHROPIC',
    modelId: 'claude-sonnet-5-5',
    inputPerMTok: 3,
    outputPerMTok: 15,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
    validFrom: '2026-11-01T00:00:00.000Z',
  }),
];

/** V3-17: бюджеты на трёх уровнях — в норме (сессия), порог (сутки), исчерпан (задача). */
export const MOCK_TOKEN_BUDGETS: TokenBudgetStatus[] = TokenBudgetListResponseSchema.parse([
  {
    budget: {
      id: '01937a5e-0b00-7000-8000-000000000001',
      tenantId: TENANT,
      scope: 'daily',
      scopeId: null,
      maxTokens: 400_000,
      maxCostUsd: '5.00',
      warnRatio: 0.8,
      onLimitAction: 'switch_to_local',
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-01T08:00:00.000Z',
    },
    usedTokens: 331_650,
    usedCostUsd: 1.27,
    ratio: 0.8291,
    level: 'warning',
    windowStart: '2026-12-03T00:00:00.000Z',
  },
  {
    budget: {
      id: '01937a5e-0b00-7000-8000-000000000002',
      tenantId: TENANT,
      scope: 'session',
      scopeId: 'thread-console',
      maxTokens: 120_000,
      maxCostUsd: null,
      warnRatio: 0.8,
      onLimitAction: 'pause',
      createdAt: '2026-12-02T09:00:00.000Z',
      updatedAt: '2026-12-02T09:00:00.000Z',
    },
    usedTokens: 38_400,
    usedCostUsd: 0.21,
    ratio: 0.32,
    level: 'ok',
    windowStart: null,
  },
  {
    budget: {
      id: '01937a5e-0b00-7000-8000-000000000003',
      tenantId: TENANT,
      scope: 'job',
      scopeId: 'run-photo-bw-42',
      maxTokens: 20_000,
      maxCostUsd: null,
      warnRatio: 0.7,
      onLimitAction: 'pause',
      createdAt: '2026-12-03T07:00:00.000Z',
      updatedAt: '2026-12-03T07:00:00.000Z',
    },
    usedTokens: 21_300,
    usedCostUsd: 0.08,
    ratio: 1.065,
    level: 'exceeded',
    windowStart: null,
  },
]);

export const MOCK_USAGE: UsageSummaryResponse = UsageSummaryResponseSchema.parse({
  groupBy: 'model',
  totalInputTokens: 182_400,
  totalOutputTokens: 41_250,
  totalCacheReadTokens: 96_000,
  totalCacheWriteTokens: 12_000,
  totalCostUsd: 1.27,
  unknownCostCalls: 1,
  buckets: [
    {
      key: 'claude-sonnet-5-5',
      calls: 37,
      inputTokens: 160_000,
      outputTokens: 38_000,
      cacheReadTokens: 96_000,
      cacheWriteTokens: 12_000,
      costUsd: 1.27,
      unknownCostCalls: 0,
    },
    {
      key: 'qwen3-coder-30b',
      calls: 12,
      inputTokens: 22_400,
      outputTokens: 3_250,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      unknownCostCalls: 1,
    },
  ],
});

export const MOCK_CLI_AGENTS: CliAgentView[] = [
  CliAgentViewSchema.parse({
    id: '01937a5e-0c01-7000-8000-00000000c001',
    tenantId: TENANT,
    type: 'CLAUDE_CLI',
    binPath: '/opt/homebrew/bin/claude',
    version: '3.2.0',
    isDefault: true,
    authMode: 'local_provider',
    secretId: null,
    localProviderId: PROVIDER_LMSTUDIO,
    localModelId: 'qwen3-coder-30b',
    lastCheckAt: '2026-12-01T08:00:00.000Z',
    lastCheckOk: true,
    lastCheckOutput: 'claude 3.2.0 (local provider)',
  }),
  // V3-11c: Gemini CLI — второй CLI-оркестратор (вход через аккаунт Google).
  CliAgentViewSchema.parse({
    id: '01937a5e-0c01-7000-8000-00000000c002',
    tenantId: TENANT,
    type: 'GEMINI_CLI',
    binPath: '/opt/homebrew/bin/gemini',
    version: '0.70.0',
    isDefault: false,
    authMode: 'subscription_login',
    secretId: null,
    localProviderId: null,
    localModelId: null,
    lastCheckAt: '2026-12-01T08:00:00.000Z',
    lastCheckOk: true,
    lastCheckOutput: '0.70.0',
    // Права в чате: /work — только у старшей модели, остальным — чтение.
    chatAccess: { default: 'read', models: { 'gemini-4-neon-high': 'work' } },
  }),
];

/** «Публикации»: ветки, влитые в main; одна уже откачена. */
export const MOCK_PUBLICATIONS: PublicationView[] = [
  PublicationViewSchema.parse({
    id: '01937a5e-0f01-7000-8000-00000000f001',
    jobId: '01937a5e-0f01-7000-8000-00000000f101',
    kind: 'CHAT',
    jobKind: 'CHAT_WORK',
    branch: 'feat/chat-composer-indicator',
    title: 'Индикатор режима READ/WORK в композере',
    mergeCommit: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
    publishedAt: '2026-12-04T09:30:00.000Z',
    revertCommit: null,
    revertedAt: null,
  }),
  PublicationViewSchema.parse({
    id: '01937a5e-0f01-7000-8000-00000000f002',
    jobId: '01937a5e-0f01-7000-8000-00000000f102',
    kind: 'NODE',
    jobKind: 'CREATE_NODE',
    branch: 'feat/node-image.grayscale.action',
    title: 'Узел: перевод изображения в ч/б',
    mergeCommit: 'b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1',
    publishedAt: '2026-12-03T17:05:00.000Z',
    revertCommit: null,
    revertedAt: null,
  }),
  PublicationViewSchema.parse({
    id: '01937a5e-0f01-7000-8000-00000000f003',
    jobId: null,
    kind: 'WORKFLOW',
    jobKind: null,
    branch: 'feat/workflow-daily-digest',
    title: 'Сценарий «Утренний дайджест»',
    mergeCommit: 'c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2',
    publishedAt: '2026-12-02T08:10:00.000Z',
    revertCommit: 'd4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2c3',
    revertedAt: '2026-12-02T12:00:00.000Z',
  }),
];

export const MOCK_GOOGLE_ACCOUNTS: GoogleAccountView[] = [
  GoogleAccountViewSchema.parse({
    id: '01937a5e-0e01-7000-8000-00000000e001',
    accountId: 'google:owner@example.com',
    accountEmail: 'owner@example.com',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'],
    hasDriveReadonly: false,
    refreshSecret: { ...secretMeta, label: 'Google refresh token' },
    scopeUpgrades: [],
    createdAt: '2026-11-15T10:00:00.000Z',
  }),
];

export const MOCK_SETTING_DEFINITIONS: SettingDefinition[] = [
  SettingDefinitionSchema.parse({
    key: 'google.oauth.clientId',
    group: 'google',
    label: { ru: 'Google OAuth Client ID', en: 'Google OAuth Client ID' },
    type: 'string',
    required: true,
    origin: 'BUILTIN',
  }),
  SettingDefinitionSchema.parse({
    key: 'ui.density',
    group: 'ui',
    label: { ru: 'Плотность интерфейса', en: 'UI density' },
    type: 'select',
    options: ['compact', 'comfortable'],
    required: false,
    origin: 'GENERATED',
  }),
];

export const MOCK_SETTING_VALUES: SettingValueView[] = [
  SettingValueViewSchema.parse({
    key: 'google.oauth.clientId',
    type: 'string',
    isSet: true,
    value: '1234567890-mock.apps.googleusercontent.com',
    secret: null,
    updatedAt: '2026-11-15T10:00:00.000Z',
  }),
  SettingValueViewSchema.parse({
    key: 'ui.density',
    type: 'select',
    isSet: false,
    value: null,
    secret: null,
    updatedAt: null,
  }),
];

export const MOCK_CHAT_THREADS: ChatThread[] = [
  ChatThreadSchema.parse({
    id: THREAD_ID,
    tenantId: TENANT,
    title: 'Как ускорить ч/б фото?',
    target: { type: 'provider', providerId: PROVIDER_ANTHROPIC, modelId: 'claude-sonnet-5-5' },
    routineId: ROUTINE_ID,
    scopeType: 'PROJECT',
    createdAt: '2026-12-01T09:10:00.000Z',
    updatedAt: '2026-12-01T09:12:00.000Z',
  }),
];

export const MOCK_CHAT_MESSAGES: ChatMessage[] = [
  ChatMessageSchema.parse({
    id: '01937a5e-0f01-7000-8000-00000000f001',
    tenantId: TENANT,
    threadId: THREAD_ID,
    role: 'user',
    content: 'Почему сценарий «Ч/б фото» упал на scan-passport.png?',
    status: 'COMPLETED',
    createdAt: '2026-12-01T09:10:00.000Z',
  }),
  ChatMessageSchema.parse({
    id: '01937a5e-0f02-7000-8000-00000000f002',
    tenantId: TENANT,
    threadId: THREAD_ID,
    role: 'assistant',
    content:
      'Файл в профиле **CMYK** — `sharp` без `toColourspace("srgb")` его не декодирует.\n\n1. Нажмите «Повторить» в алерте после правки узла.\n2. Или пропустите шаг — остальные 2 фото уже готовы.',
    status: 'COMPLETED',
    modelUsed: 'claude-sonnet-5-5',
    inputTokens: 1840,
    outputTokens: 96,
    toolCalls: [
      { tool: 'ocr', tier: 1, status: 'ok', durationMs: 38, costUsd: 0 },
      { tool: 'rag_search', tier: 1, status: 'ok', durationMs: 24, costUsd: 0 },
    ],
    cards: [{ type: 'agent_instruction', instructionId: '01937a5e-0a19-7000-8000-000000000001' }],
    createdAt: '2026-12-01T09:10:04.000Z',
  }),
];

/** V3-18: тред с потоковым ответом, сменой модели и FAILED-репликой (секция `/lab` chat-streaming). */
export const MOCK_STREAM_THREAD_ID = '01937a5e-00c2-7000-8000-0000000000c2';
export const MOCK_STREAM_REPLY_ID = '01937a5e-0f18-7000-8000-00000000f018';
/** Часть ответа, уже «напечатанная» воркером (дельта `chat.stream.delta`, только RAM). */
export const MOCK_STREAM_PARTIAL =
  'Сейчас внимания требуют две вещи: алерт Drive 403 у «Ч/б фото» (аккаунт google:me) и ';

export const MOCK_STREAM_THREAD: ChatThread = ChatThreadSchema.parse({
  id: MOCK_STREAM_THREAD_ID,
  tenantId: TENANT,
  title: 'Сводка дня',
  target: { type: 'provider', providerId: PROVIDER_ANTHROPIC, modelId: 'claude-haiku-5-5' },
  scopeType: 'PROJECT',
  rollingSummary: 'Владелец разбирает утренние запуски; бюджет daily почти исчерпан.',
  createdAt: '2026-12-01T09:20:00.000Z',
  updatedAt: '2026-12-01T09:24:00.000Z',
});

const streamMsg = (
  n: number,
  role: 'user' | 'assistant',
  content: string,
  extra: Record<string, unknown> = {},
): ChatMessage =>
  ChatMessageSchema.parse({
    id: `01937a5e-0f1${n.toString(16)}-7000-8000-00000000f01${n.toString(16)}`,
    tenantId: TENANT,
    threadId: MOCK_STREAM_THREAD_ID,
    role,
    content,
    status: 'COMPLETED',
    createdAt: `2026-12-01T09:2${Math.floor(n / 2)}:0${n % 2}.000Z`,
    ...extra,
  });

export const MOCK_STREAM_MESSAGES: ChatMessage[] = [
  streamMsg(1, 'user', 'Сколько запусков было сегодня?'),
  streamMsg(2, 'assistant', 'Сегодня 3 запуска «Ч/б фото»: 2 успешно, 1 ждёт решения по алерту.', {
    modelUsed: 'claude-sonnet-5-5',
    inputTokens: 1520,
    outputTokens: 31,
  }),
  streamMsg(3, 'user', 'Переключаюсь на локальную модель. Что с устройствами?'),
  streamMsg(4, 'assistant', 'Оба устройства онлайн: server и phone-console.', {
    modelUsed: 'qwen3-coder-30b',
    inputTokens: 1610,
    outputTokens: 14,
  }),
  streamMsg(5, 'user', 'Сделай подробный отчёт за месяц'),
  streamMsg(6, 'assistant', 'Бюджет токенов «daily» исчерпан (TOKEN_BUDGET_EXCEEDED)', {
    status: 'FAILED',
    modelUsed: 'claude-opus-5-5',
  }),
  streamMsg(7, 'user', 'Тогда коротко: что сейчас требует внимания?'),
  ChatMessageSchema.parse({
    id: MOCK_STREAM_REPLY_ID,
    tenantId: TENANT,
    threadId: MOCK_STREAM_THREAD_ID,
    role: 'assistant',
    content: '',
    status: 'QUEUED',
    modelUsed: 'claude-haiku-5-5',
    createdAt: '2026-12-01T09:24:00.000Z',
  }),
];

export const MOCK_EXPERIENCE: ExperienceSearchResponse = ExperienceSearchResponseSchema.parse({
  mode: 'vector',
  hits: [
    {
      id: 'exp-1',
      score: 0.91,
      payload: {
        tenant_id: TENANT,
        namespace: 'default',
        kind: 'routine_architecture',
        ref: { routineId: ROUTINE_ID },
        title: 'Ч/б фото из Google Drive',
        text: 'Папка Drive → sharp grayscale → папка Drive «ЧБ».',
        graph_summary: 'gdrive.folder.source → image.grayscale → gdrive.folder.receiver',
        success: true,
        lang: 'ru',
        created_at: '2026-11-20T12:00:00.000Z',
      },
    },
    {
      id: 'exp-2',
      score: 0.74,
      payload: {
        tenant_id: TENANT,
        namespace: 'default',
        kind: 'routine_prompt',
        ref: {},
        title: 'OCR сканов паспорта',
        text: 'Сканы из папки → OCR → JSON с полями паспорта.',
        success: true,
        lang: 'ru',
        created_at: '2026-11-22T12:00:00.000Z',
      },
    },
  ],
});

export const MOCK_USER_INPUT: UserInputRequest = UserInputRequestSchema.parse({
  id: '01937a5e-0b02-7000-8000-00000000b002',
  jobId: MOCK_JOB_ID,
  kind: 'CHOICE',
  title: 'Куда складывать ч/б копии?',
  body: 'Агент нашёл две подходящие папки в Google Drive. Выберите одну:',
  options: [
    { id: 'bw', label: 'Фото / ЧБ' },
    { id: 'new', label: 'Создать «Фото ЧБ 2026»' },
  ],
  status: 'PENDING',
});

/** V3-11: по одному запросу ввода каждого вида — секция `/lab` «Интерактивные карточки». */
export const MOCK_INPUT_KINDS: UserInputRequest[] = (
  [
    {
      kind: 'QR',
      title: 'Привяжите WhatsApp',
      body: 'Отсканируйте код в приложении.',
      qrPayload: 'elsync://pair/whatsapp/demo',
    },
    { kind: 'FOLDER_PICK', title: 'Папка с фото', body: 'Откуда брать фото для ч/б копий?' },
    {
      kind: 'SECRET',
      title: 'Токен Telegram-бота',
      body: 'Значение уйдёт прямо в хранилище секретов.',
      settingKey: 'telegram.botToken',
    },
    {
      kind: 'CONFIRM',
      title: 'Изменения вне allowlist',
      body: 'Агент хочет изменить файлы вне разрешённых путей.',
      details: { pathsKey: 'nodes', paths: ['apps/server/src/main.ts'] },
    },
    {
      kind: 'CHOICE',
      title: MOCK_USER_INPUT.title,
      body: MOCK_USER_INPUT.body,
      options: MOCK_USER_INPUT.options,
    },
    {
      kind: 'INSTRUCTIONS',
      title: 'Создайте бота в @BotFather',
      body: '1. /newbot\n2. Скопируйте токен\n3. Нажмите «Готово»',
    },
    { kind: 'TEXT', title: 'Подпись к копиям', body: 'Какой суффикс добавлять к имени файла?' },
    {
      kind: 'OAUTH_CONNECT',
      title: 'Подключите Google Drive',
      body: 'Нужен доступ drive.file к папке с фото.',
    },
  ] as const
).map((r, i) =>
  UserInputRequestSchema.parse({
    ...r,
    id: `01937a5e-0b10-7000-8000-00000000b0${(16 + i).toString(16).padStart(2, '0')}`,
    jobId: MOCK_JOB_ID,
    status: 'PENDING',
  }),
);

// ── V3-19: `agent_instructions`, плашки субагентов и дисковые логи ─────────

export const MOCK_INSTRUCTION_DEMO_ID = '01937a5e-0a19-7000-8000-000000000001';
export const MOCK_INSTRUCTION_PUBLISHED_ID = '01937a5e-0a19-7000-8000-000000000002';

export const MOCK_SUBAGENT_SHOWCASE: SubagentRun[] = [
  {
    tool: 'ocr',
    tier: 1,
    status: 'ok',
    provider: 'OLLAMA',
    modelId: 'qwen2.5:7b',
    durationMs: 41,
    costUsd: 0,
  },
  {
    tool: 'stt',
    tier: 1,
    status: 'ok',
    provider: 'OLLAMA',
    modelId: 'faster-whisper',
    durationMs: 65,
    costUsd: 0,
  },
  {
    tool: 'rag_search',
    tier: 1,
    status: 'escalated',
    provider: 'OLLAMA',
    modelId: 'qwen2.5:7b',
    durationMs: 118,
    costUsd: 0,
    error: 'Ответ не прошёл outputSchema',
  },
  {
    tool: 'rag_search',
    tier: 2,
    status: 'ok',
    provider: 'ANTHROPIC',
    modelId: 'claude-haiku-5-5',
    durationMs: 280,
    inputTokens: 420,
    outputTokens: 95,
    costUsd: 0.0008,
  },
  { tool: 'quickjs_eval', tier: 1, status: 'ok', durationMs: 12, costUsd: 0 },
  {
    tool: 'summarize',
    tier: 3,
    status: 'ok',
    provider: 'ANTHROPIC',
    modelId: 'claude-sonnet-5-5',
    durationMs: 640,
    inputTokens: 1200,
    outputTokens: 180,
    costUsd: 0.0063,
  },
].map((r) => SubagentRunSchema.parse(r));

export const MOCK_AGENT_INSTRUCTIONS: AgentInstructionView[] =
  AgentInstructionListResponseSchema.parse([
    {
      id: MOCK_INSTRUCTION_DEMO_ID,
      tenantId: TENANT,
      namespace: `workflow:${ROUTINE_ID}`,
      scopeType: 'WORKFLOW',
      scopeId: ROUTINE_ID,
      workflowId: ROUTINE_ID,
      chatSessionId: THREAD_ID,
      sourceMessageId: '01937a5e-0f02-7000-8000-00000000f002',
      promptText:
        'Добавь конвертацию CMYK → sRGB перед grayscale в узле обработки изображений и покрой юнит-тестом.',
      targetOrchestrator: 'claude_cli',
      status: 'DEMO_READY',
      agentJobId: MOCK_JOB_ID,
      jobStatus: 'READY_FOR_REVIEW',
      gitBranch: 'feat/workflow-bw-cmyk',
      previewUrl: null,
      subagentRuns: MOCK_SUBAGENT_SHOWCASE.slice(0, 5),
      logFileUri: `file:///tmp/elsync-logs/agent-jobs/${MOCK_JOB_ID}.log`,
      resultSummary: 'Добавлен toColourspace("srgb") в image.grayscale.action + 2 теста CMYK.',
      error: null,
      createdAt: '2026-12-01T09:11:00.000Z',
      finishedAt: '2026-12-01T09:11:48.000Z',
    },
    {
      id: MOCK_INSTRUCTION_PUBLISHED_ID,
      tenantId: TENANT,
      namespace: 'default',
      scopeType: 'PROJECT',
      scopeId: null,
      workflowId: null,
      chatSessionId: THREAD_ID,
      sourceMessageId: null,
      promptText: 'Задокументируй лимиты песочницы QuickJS (128 МБ, 30 с) в docs/quickjs.md.',
      targetOrchestrator: 'gemini_cli',
      status: 'PUBLISHED',
      agentJobId: '01937a5e-0b01-7000-8000-00000000b099',
      jobStatus: 'PUBLISHED',
      gitBranch: 'feat/chat-quickjs-docs',
      previewUrl: null,
      subagentRuns: [MOCK_SUBAGENT_SHOWCASE[5]],
      logFileUri: 'file:///tmp/elsync-logs/agent-jobs/01937a5e-0b01-7000-8000-00000000b099.log',
      resultSummary: 'Документация обновлена и влита в main.',
      error: null,
      createdAt: '2026-11-28T14:00:00.000Z',
      finishedAt: '2026-11-28T14:01:10.000Z',
    },
  ]);

export const MOCK_INSTRUCTION_GATES: AgentGatesResult = AgentGatesResultSchema.parse({
  jobId: MOCK_JOB_ID,
  build: { ok: true, durationMs: 820 },
  typecheck: { ok: true, durationMs: 610 },
  test: { ok: true, durationMs: 940 },
  allowlist: { ok: true, violations: [] },
  durationMs: 2370,
});

export const MOCK_INSTRUCTION_LOG: AgentInstructionLogResponse =
  AgentInstructionLogResponseSchema.parse({
    instructionId: MOCK_INSTRUCTION_DEMO_ID,
    available: true,
    text: [
      '2026-12-01T09:11:02.110Z [stdout] {"type":"system","subtype":"init","model":"claude-sonnet-5-5"}',
      '2026-12-01T09:11:15.420Z [stdout] delegate(rag_search) tier=1 escalated → tier=2 ok (280 ms)',
      '2026-12-01T09:11:47.900Z [stdout] {"type":"result","is_error":false,"result":"CMYK → sRGB ready"}',
    ].join('\n'),
    truncated: false,
    sizeBytes: 312,
  });
