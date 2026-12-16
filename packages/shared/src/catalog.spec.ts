import { describe, expect, it } from 'vitest';
import {
  AgentPromptSchema,
  UserInputRequestSchema,
  agentPathAllowlist,
  CHAT_FILE_WRITE_PATH_ALLOWLIST,
  isChatWorkAllowed,
} from './agent.js';
import {
  ArtifactUploadResponseSchema,
  ElementInvokeRequestSchema,
  ElementManifestSchema,
  ExecutionModelSchema,
  ManipulatorJobStatusSchema,
  elementExposure,
  elementMcpToolName,
  type ElementManifest,
} from './element.js';
import { ExperiencePayloadSchema } from './memory.js';
import {
  LmStudioConfigSchema,
  MAGNITUDE_DEFAULT_BASE_URL,
  MAGNITUDE_DEFAULT_MODEL_ID,
  MagnitudeConfigSchema,
  ModelProfileSchema,
  ProviderTypeSchema,
  SettingDefinitionSchema,
  TestMagnitudeRequestSchema,
  TestProviderConnectionResponseSchema,
  normalizeLmStudioBaseUrl,
  normalizeMagnitudeBaseUrl,
  normalizeProviderTypeAlias,
} from './settings.js';

const grayscale: ElementManifest = {
  key: 'image.grayscale',
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Ч/б', en: 'Grayscale' },
  description: { ru: 'Перевод в оттенки серого', en: 'Convert to grayscale' },
  inputKinds: ['image'],
  outputKinds: ['image'],
  configSchema: { type: 'object', properties: {} },
  executionModel: 'sync',
};

describe('ElementManifestSchema', () => {
  it('принимает манипулятор, источник и приёмник', () => {
    expect(ElementManifestSchema.safeParse(grayscale).success).toBe(true);
    const source = {
      ...grayscale,
      key: 'local.folder.source',
      kind: 'SOURCE',
      inputKinds: [],
      outputKinds: ['file'],
      supportsWatch: true,
    };
    expect(ElementManifestSchema.safeParse(source).success).toBe(true);
    const receiver = {
      ...grayscale,
      key: 'local.folder.receiver',
      kind: 'RECEIVER',
      outputKinds: [],
      preserveIncomingKindDefault: true,
    };
    expect(ElementManifestSchema.safeParse(receiver).success).toBe(true);
  });

  it.each([
    ['SOURCE со входами', { kind: 'SOURCE', supportsWatch: true }],
    ['RECEIVER с выходами', { kind: 'RECEIVER' }],
    ['MANIPULATOR без входов', { inputKinds: [] }],
    ['повтор kind', { inputKinds: ['image', 'image'] }],
    ['supportsWatch у манипулятора', { supportsWatch: true }],
    ['preserveIncomingKindDefault у манипулятора', { preserveIncomingKindDefault: true }],
    ['версия не semver', { version: '1.0' }],
    ['ключ без точки', { key: 'grayscale' }],
    ['ключ с заглавными', { key: 'Image.Grayscale' }],
    ['нет en-названия', { name: { ru: 'Ч/б' } }],
    ['requiredSecrets с плохим ключом', { requiredSecrets: ['Google OAuth'] }],
    ['exposure без mcp', { exposure: { api: true } }],
    [
      'inputSchema у источника',
      { kind: 'SOURCE', inputKinds: [], inputSchema: { type: 'object' } },
    ],
    [
      'outputSchema у приёмника',
      { kind: 'RECEIVER', outputKinds: [], outputSchema: { type: 'object' } },
    ],
    [
      'приёмник, открытый для MCP',
      { kind: 'RECEIVER', outputKinds: [], exposure: { api: false, mcp: true } },
    ],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(ElementManifestSchema.safeParse({ ...grayscale, ...overrides }).success).toBe(false);
  });
});

describe('Манипулятор как MCP/API-модуль (§3.2.1, §1.11)', () => {
  it('внешняя публикация по V2 строго opt-in false по умолчанию; с явным exposure активируется', () => {
    // По умолчанию манипулятор НЕ опубликован (opt-in)
    expect(elementExposure(grayscale)).toEqual({ api: false, mcp: false, scopes: [] });
    // При явном включении
    expect(
      elementExposure({ kind: 'MANIPULATOR', exposure: { api: true, mcp: true, scopes: [] } }),
    ).toEqual({
      api: true,
      mcp: true,
      scopes: [],
    });
    expect(
      elementExposure({
        kind: 'MANIPULATOR',
        exposure: { api: true, mcp: false, scopes: ['image:read'] },
      }),
    ).toEqual({
      api: true,
      mcp: false,
      scopes: ['image:read'],
    });
    // Источник и приёмник всегда закрыты вне графа
    expect(elementExposure({ kind: 'SOURCE' })).toEqual({ api: false, mcp: false, scopes: [] });
    expect(
      elementExposure({ kind: 'RECEIVER', exposure: { api: false, mcp: false, scopes: [] } }),
    ).toEqual({
      api: false,
      mcp: false,
      scopes: [],
    });
  });

  it('ElementManifestSchema поддерживает uiSchema, executionModel (sync/async_job) и exposure со scopes', () => {
    const parsed = ElementManifestSchema.parse({
      ...grayscale,
      uiSchema: { type: 'object', properties: { previewUrl: { type: 'string' } } },
      executionModel: 'async_job',
      exposure: {
        api: true,
        mcp: true,
        mcpToolName: 'custom_grayscale_tool',
        scopes: ['media:edit'],
      },
    });

    expect(parsed.uiSchema).toBeDefined();
    expect(parsed.executionModel).toBe('async_job');
    expect(parsed.exposure).toEqual({
      api: true,
      mcp: true,
      mcpToolName: 'custom_grayscale_tool',
      scopes: ['media:edit'],
    });

    // executionModel по умолчанию = 'sync'
    const defaultModel = ElementManifestSchema.parse(grayscale);
    expect(defaultModel.executionModel).toBe('sync');
    expect(ExecutionModelSchema.parse('sync')).toBe('sync');
  });

  it('ArtifactUploadResponseSchema и ManipulatorJobStatusSchema валидируют схемы V2', () => {
    const upload = ArtifactUploadResponseSchema.parse({
      artifactId: '11111111-1111-4111-8111-111111111111',
      sizeBytes: 1024,
      mimeType: 'image/png',
    });
    expect(upload.artifactId).toBe('11111111-1111-4111-8111-111111111111');

    const job = ManipulatorJobStatusSchema.parse({
      jobId: '22222222-2222-4222-8222-222222222222',
      status: 'RUNNING',
    });
    expect(job.status).toBe('RUNNING');
  });

  it('принимает манипулятор с inputSchema/outputSchema и явным exposure', () => {
    const manifest = {
      ...grayscale,
      inputSchema: { type: 'object', properties: { kind: { const: 'image' } } },
      outputSchema: { type: 'object' },
      exposure: { api: true, mcp: false, scopes: [] },
    };
    expect(ElementManifestSchema.parse(manifest).exposure).toEqual({
      api: true,
      mcp: false,
      scopes: [],
    });
  });

  it('имя MCP-инструмента однозначно и без точек, поддерживает кастомное mcpToolName', () => {
    expect(elementMcpToolName('image.grayscale')).toBe('element__image_grayscale');
    expect(elementMcpToolName('image.grayscale', 'custom_tool')).toBe('custom_tool');
    expect(elementMcpToolName('gdrive.folder-copy.receiver')).toBe(
      'element__gdrive_folder-copy_receiver',
    );
    expect(() => elementMcpToolName('../etc')).toThrow();
  });

  it('invoke-запрос: config + input без служебных полей конверта', () => {
    expect(
      ElementInvokeRequestSchema.safeParse({
        config: { nameTemplate: '{name}_bw{ext}' },
        input: { kind: 'text', data: 'привет' },
      }).success,
    ).toBe(true);
    expect(
      ElementInvokeRequestSchema.safeParse({
        config: {},
        input: { kind: 'text', data: 'x', origin: { tenantId: 'local' } },
      }).success,
    ).toBe(false);
    expect(
      ElementInvokeRequestSchema.safeParse({ config: {}, input: { kind: 'zip' } }).success,
    ).toBe(false);
  });
});

describe('SettingDefinitionSchema', () => {
  const base = {
    key: 'ui.language',
    group: 'language',
    label: { ru: 'Язык', en: 'Language' },
    required: true,
    origin: 'BUILTIN',
  };

  it('select требует уникальные options, остальные типы — без options', () => {
    expect(
      SettingDefinitionSchema.safeParse({ ...base, type: 'select', options: ['ru', 'en'] }).success,
    ).toBe(true);
    expect(SettingDefinitionSchema.safeParse({ ...base, type: 'select' }).success).toBe(false);
    expect(
      SettingDefinitionSchema.safeParse({ ...base, type: 'select', options: ['ru', 'ru'] }).success,
    ).toBe(false);
    expect(
      SettingDefinitionSchema.safeParse({ ...base, type: 'secret', options: ['x'] }).success,
    ).toBe(false);
    expect(SettingDefinitionSchema.safeParse({ ...base, type: 'secret' }).success).toBe(true);
  });

  it.each([
    ['неизвестный type', { type: 'password' }],
    ['неизвестный origin', { type: 'string', origin: 'USER' }],
    ['ключ с пробелом', { type: 'string', key: 'ui language' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(SettingDefinitionSchema.safeParse({ ...base, ...overrides }).success).toBe(false);
  });
});

describe('ModelProfileSchema', () => {
  it('пустой профиль — primary null и пустые fallbacks', () => {
    expect(
      ModelProfileSchema.parse({ purpose: 'routine_build', primary: null, fallbacks: [] }).primary,
    ).toBeNull();
  });

  it('отклоняет неизвестное назначение и modelId без провайдера', () => {
    expect(
      ModelProfileSchema.safeParse({ purpose: 'chat', primary: null, fallbacks: [] }).success,
    ).toBe(false);
    expect(
      ModelProfileSchema.safeParse({
        purpose: 'element_runtime',
        primary: { modelId: 'm' },
        fallbacks: [],
      }).success,
    ).toBe(false);
  });
});

describe('AgentPromptSchema', () => {
  const base = { text: 'Сделай ч/б копии фото', inputMode: 'text', model: { agent: 'claude_cli' } };
  const folderId = '1b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';

  it.each([
    ['CREATE_WORKFLOW без папки', { kind: 'CREATE_WORKFLOW' }],
    ['CREATE_ROUTINE без папки', { kind: 'CREATE_ROUTINE' }],
    ['EDIT_NODE без nodeId', { kind: 'EDIT_NODE', workflowId: folderId }],
    ['CREATE_NODE без nodeKind/elementKind', { kind: 'CREATE_NODE' }],
    ['пустой текст', { kind: 'ADD_SETTING', text: '' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(AgentPromptSchema.safeParse({ ...base, ...overrides }).success).toBe(false);
  });

  it('принимает CREATE_WORKFLOW/CREATE_ROUTINE с папкой, CREATE_NODE и ADD_SETTING без привязок', () => {
    expect(
      AgentPromptSchema.safeParse({ ...base, kind: 'CREATE_WORKFLOW', folderId }).success,
    ).toBe(true);
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'CREATE_ROUTINE', folderId }).success).toBe(
      true,
    );
    expect(
      AgentPromptSchema.safeParse({ ...base, kind: 'CREATE_NODE', nodeKind: 'ACTION' }).success,
    ).toBe(true);
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'ADD_SETTING' }).success).toBe(true);
  });

  it('CHAT_FILE_WRITE требует chatThreadId, у остальных видов он запрещён', () => {
    const chatThreadId = '2b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'CHAT_FILE_WRITE' }).success).toBe(false);
    expect(
      AgentPromptSchema.safeParse({ ...base, kind: 'CHAT_FILE_WRITE', chatThreadId }).success,
    ).toBe(true);
    expect(
      AgentPromptSchema.safeParse({ ...base, kind: 'ADD_SETTING', chatThreadId }).success,
    ).toBe(false);
  });

  it('CHAT_WORK требует chatThreadId и правит весь репозиторий', () => {
    const chatThreadId = '2b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'CHAT_WORK' }).success).toBe(false);
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'CHAT_WORK', chatThreadId }).success).toBe(
      true,
    );
    expect(agentPathAllowlist('CHAT_WORK')).toEqual(['**']);
  });

  it('права моделей CLI: правило модели важнее default, без настройки /work разрешён', () => {
    expect(isChatWorkAllowed(null, 'opus')).toBe(true);
    const access = { default: 'read' as const, models: { opus: 'work' as const } };
    expect(isChatWorkAllowed(access, 'opus')).toBe(true);
    expect(isChatWorkAllowed(access, 'haiku')).toBe(false);
    expect(isChatWorkAllowed(access, undefined)).toBe(false);
    expect(isChatWorkAllowed({ default: 'work', models: { '': 'read' } }, null)).toBe(false);
  });

  it('allowlist CHAT_FILE_WRITE — только скиллы, docs, README и отчёты; задачи кода — V3 nodes/** и skills/workflows/**', () => {
    expect(agentPathAllowlist('CHAT_FILE_WRITE')).toEqual([
      '.claude/skills/**',
      'docs/**',
      'README.md',
      'reports/**',
    ]);
    expect(agentPathAllowlist('CHAT_FILE_WRITE')).toBe(CHAT_FILE_WRITE_PATH_ALLOWLIST);
    expect(agentPathAllowlist('CREATE_NODE')).toContain('apps/server/src/nodes/**');
    expect(agentPathAllowlist('CREATE_NODE')).toContain('.claude/skills/workflows/**');
    expect(agentPathAllowlist('CREATE_NODE')).not.toContain('apps/server/src/elements/**');
    expect(agentPathAllowlist('CREATE_NODE')).not.toContain('docs/**');
  });
});

describe('UserInputRequestSchema', () => {
  const base = {
    id: '01937a5e-0001-7000-8000-000000000001',
    jobId: '01937a5e-0002-7000-8000-000000000002',
    title: 'Ключ бота',
    body: 'Вставьте токен',
    status: 'PENDING',
  };

  it('CHOICE требует options, QR — qrPayload', () => {
    expect(UserInputRequestSchema.safeParse({ ...base, kind: 'CHOICE' }).success).toBe(false);
    expect(
      UserInputRequestSchema.safeParse({
        ...base,
        kind: 'CHOICE',
        options: [{ id: 'a', label: 'A' }],
      }).success,
    ).toBe(true);
    expect(UserInputRequestSchema.safeParse({ ...base, kind: 'QR' }).success).toBe(false);
    expect(
      UserInputRequestSchema.safeParse({ ...base, kind: 'SECRET', settingKey: 'telegram.botToken' })
        .success,
    ).toBe(true);
    expect(
      UserInputRequestSchema.safeParse({
        ...base,
        kind: 'CONFIRM',
        options: [
          { id: 'confirm', label: 'Подтвердить' },
          { id: 'reject', label: 'Отклонить' },
        ],
        details: {
          pathsKey: 'apps/server/src/x.ts',
          paths: ['apps/server/src/x.ts'],
        },
      }).success,
    ).toBe(true);
  });
});

describe('ExperiencePayloadSchema', () => {
  const point = {
    tenant_id: 'local',
    namespace: 'routine:0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    kind: 'routine_architecture',
    ref: { routineId: '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b' },
    title: 'Ч/б фото',
    text: 'Делает ч/б копии фото из папки Drive',
    graph_summary: 'gdrive.folder.source → image.grayscale → gdrive.folder.receiver',
    success: true,
    lang: 'ru',
    created_at: '2026-11-29T10:00:00.000Z',
  };

  it('принимает точку §7.3 и требует tenant_id', () => {
    expect(ExperiencePayloadSchema.safeParse(point).success).toBe(true);
    const { tenant_id: _tenant, ...withoutTenant } = point;
    expect(ExperiencePayloadSchema.safeParse(withoutTenant).success).toBe(false);
    expect(ExperiencePayloadSchema.safeParse({ ...point, kind: 'chat_log' }).success).toBe(false);
  });
});

describe('LM Studio Provider contracts and normalization', () => {
  it('ProviderTypeSchema включает LM_STUDIO', () => {
    expect(ProviderTypeSchema.options).toContain('LM_STUDIO');
  });

  it('normalizeLmStudioBaseUrl корректно приводит адрес к /v1 и защищает от дублей', () => {
    expect(normalizeLmStudioBaseUrl()).toBe('http://localhost:1234/v1');
    expect(normalizeLmStudioBaseUrl('')).toBe('http://localhost:1234/v1');
    expect(normalizeLmStudioBaseUrl('http://localhost:1234')).toBe('http://localhost:1234/v1');
    expect(normalizeLmStudioBaseUrl('http://localhost:1234/')).toBe('http://localhost:1234/v1');
    expect(normalizeLmStudioBaseUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1');
    expect(normalizeLmStudioBaseUrl('http://localhost:1234/v1/')).toBe('http://localhost:1234/v1');
    expect(normalizeLmStudioBaseUrl('http://host.docker.internal:1234')).toBe(
      'http://host.docker.internal:1234/v1',
    );
    expect(normalizeLmStudioBaseUrl('http://192.168.1.100:1234/v1')).toBe(
      'http://192.168.1.100:1234/v1',
    );
    expect(normalizeLmStudioBaseUrl('localhost:1234')).toBe('http://localhost:1234/v1');
  });

  it('LmStudioConfigSchema валидирует конфигурацию и дефолты', () => {
    const parsed = LmStudioConfigSchema.parse({});
    expect(parsed.contextLength).toBe(32768);
    expect(parsed.temperature).toBe(0.7);
    expect(parsed.capabilities).toEqual({
      streaming: true,
      toolCalling: true,
      structuredOutputs: true,
    });
    expect(parsed.roleAssignments).toEqual({
      tier1Subagent: true,
      alertResolver: true,
      fallbackProvider: true,
    });
  });

  it('TestProviderConnectionResponseSchema валидирует ответ проверки', () => {
    const res = TestProviderConnectionResponseSchema.parse({
      ok: true,
      latencyMs: 42,
      models: [{ id: 'qwen2.5-coder-7b', displayName: 'Qwen 2.5 Coder 7B' }],
    });
    expect(res.ok).toBe(true);
    expect(res.models[0]?.id).toBe('qwen2.5-coder-7b');
  });
});

describe('Magnitude Provider contracts and normalization', () => {
  it('normalizeMagnitudeBaseUrl приводит порт 10100 к /inference/v1 и сохраняет legacy URL', () => {
    expect(normalizeMagnitudeBaseUrl()).toBe(MAGNITUDE_DEFAULT_BASE_URL);
    expect(normalizeMagnitudeBaseUrl('')).toBe('http://127.0.0.1:10100/inference/v1');
    expect(normalizeMagnitudeBaseUrl('http://127.0.0.1:10100')).toBe(
      'http://127.0.0.1:10100/inference/v1',
    );
    expect(normalizeMagnitudeBaseUrl('http://127.0.0.1:10100/v1')).toBe(
      'http://127.0.0.1:10100/inference/v1',
    );
    expect(normalizeMagnitudeBaseUrl('http://127.0.0.1:10100/inference/')).toBe(
      'http://127.0.0.1:10100/inference/v1',
    );
    expect(normalizeMagnitudeBaseUrl('http://host.docker.internal:10100')).toBe(
      'http://host.docker.internal:10100/inference/v1',
    );
    expect(normalizeMagnitudeBaseUrl('127.0.0.1:10100')).toBe(
      'http://127.0.0.1:10100/inference/v1',
    );
    expect(normalizeMagnitudeBaseUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1');
  });

  it('normalizeProviderTypeAlias поддерживает magnitude и legacy lm_studio', () => {
    expect(normalizeProviderTypeAlias('magnitude')).toBe('LM_STUDIO');
    expect(normalizeProviderTypeAlias('MAGNITUDE')).toBe('LM_STUDIO');
    expect(normalizeProviderTypeAlias('lm_studio')).toBe('LM_STUDIO');
    expect(normalizeProviderTypeAlias('lm-studio')).toBe('LM_STUDIO');
    expect(normalizeProviderTypeAlias('ollama')).toBe('OLLAMA');
    expect(normalizeProviderTypeAlias('unknown')).toBeNull();
  });

  it('MagnitudeConfigSchema и TestMagnitudeRequestSchema валидируют дефолты', () => {
    expect(MAGNITUDE_DEFAULT_MODEL_ID).toBe('Qwen3.8 Flash Next');
    const cfg = MagnitudeConfigSchema.parse({ defaultModelId: MAGNITUDE_DEFAULT_MODEL_ID });
    expect(cfg.roleAssignments?.tier1Subagent).toBe(true);
    expect(cfg.roleAssignments?.alertResolver).toBe(true);
    expect(TestMagnitudeRequestSchema.parse({ baseUrl: 'http://127.0.0.1:10100' }).baseUrl).toBe(
      'http://127.0.0.1:10100',
    );
  });
});
