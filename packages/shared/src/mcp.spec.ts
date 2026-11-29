import { describe, expect, it } from 'vitest';
import {
  AnswerUserInputSecretRequestSchema,
  AnswerUserInputSecretResponseSchema,
  CliAgentCheckResultSchema,
  CliAgentViewSchema,
  CreateAgentJobRequestSchema,
  PatchCliAgentRequestSchema,
  PostAgentMessageRequestSchema,
  PreviewStatusSchema,
  UserInputRequestsQuerySchema,
} from './agent.js';
import {
  AskUserInputSchema,
  CreateMcpAccessTokenRequestSchema,
  CreateMcpAccessTokenResponseSchema,
  DelegateInputSchema,
  McpAccessTokenViewSchema,
  McpTokenKindSchema,
  McpToolCallRequestSchema,
  McpToolCallResponseSchema,
  McpToolDescriptorSchema,
  McpToolsListRequestSchema,
  McpToolsListResponseSchema,
  ReportProgressInputSchema,
  SearchExperienceInputSchema,
} from './mcp.js';

const UUID_1 = '01937a5e-0001-7000-8000-000000000001';
const UUID_2 = '01937a5e-0002-7000-8000-000000000002';
const TS = '2026-11-29T10:00:00.000Z';

describe('Контракты агентских задач, CLI-агентов и превью (T08b)', () => {
  it('CreateAgentJobRequest принимает валидный AgentPrompt', () => {
    const parsed = CreateAgentJobRequestSchema.parse({
      kind: 'CREATE_ROUTINE',
      folderId: UUID_1,
      text: 'Собери рутину',
      inputMode: 'text',
      model: { agent: 'claude_cli' },
    });
    expect(parsed.kind).toBe('CREATE_ROUTINE');
    expect(
      CreateAgentJobRequestSchema.safeParse({
        kind: 'CREATE_ROUTINE',
        text: 'Без папки',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      }).success,
    ).toBe(false);
  });

  it('PostAgentMessageRequest выставляет inputMode=text по умолчанию и принимает nodeId', () => {
    expect(PostAgentMessageRequestSchema.parse({ text: '  Поправь узел  ' })).toEqual({
      text: 'Поправь узел',
      inputMode: 'text',
    });
    expect(
      PostAgentMessageRequestSchema.parse({
        text: 'Озвучка',
        nodeId: UUID_1,
        inputMode: 'voice',
      }),
    ).toEqual({
      text: 'Озвучка',
      nodeId: UUID_1,
      inputMode: 'voice',
    });
    expect(PostAgentMessageRequestSchema.safeParse({ text: '   ' }).success).toBe(false);
  });

  it('CliAgentView, CliAgentCheckResult и PatchCliAgentRequest', () => {
    const agent = CliAgentViewSchema.parse({
      id: UUID_1,
      tenantId: 'local',
      type: 'CLAUDE_CLI',
      binPath: '/usr/local/bin/claude',
      version: '2.1.330',
      isDefault: true,
      authMode: 'subscription_login',
      secretId: null,
      secret: null,
      localProviderId: null,
      localModelId: null,
      lastCheckAt: TS,
      lastCheckOk: true,
      lastCheckOutput: '2.1.330 (Claude Code)',
    });
    expect(
      CliAgentCheckResultSchema.parse({
        ok: true,
        checkedAt: TS,
        version: '2.1.330',
        output: '2.1.330 (Claude Code)',
        agent,
      }).ok,
    ).toBe(true);

    expect(PatchCliAgentRequestSchema.safeParse({}).success).toBe(false);
    expect(
      PatchCliAgentRequestSchema.parse({
        authMode: 'api_key',
        secretId: UUID_2,
        isDefault: true,
      }),
    ).toEqual({ authMode: 'api_key', secretId: UUID_2, isDefault: true });
    expect(PatchCliAgentRequestSchema.safeParse({ binPath: '   ' }).success).toBe(false);
    expect(
      PatchCliAgentRequestSchema.parse({
        authMode: 'local_provider',
        localProviderId: UUID_2,
        localModelId: ' qwen2.5-coder ',
      }),
    ).toEqual({
      authMode: 'local_provider',
      localProviderId: UUID_2,
      localModelId: 'qwen2.5-coder',
    });
    expect(PatchCliAgentRequestSchema.safeParse({ localModelId: '' }).success).toBe(false);
  });

  it('PreviewStatus валидирует порт и статус', () => {
    expect(
      PreviewStatusSchema.parse({
        jobId: UUID_1,
        status: 'running',
        port: 4100,
        url: `/preview/${UUID_1}/`,
        hasWebBuild: false,
        lastHealthCheckAt: TS,
        error: null,
      }).port,
    ).toBe(4100);
    expect(
      PreviewStatusSchema.safeParse({
        jobId: UUID_1,
        status: 'running',
        port: 70_000,
        url: null,
        hasWebBuild: false,
        lastHealthCheckAt: null,
        error: null,
      }).success,
    ).toBe(false);
  });
});

describe('Контракты MCP-шлюза и токенов (T08b)', () => {
  it('McpTokenKind включает JOB и ELEMENT', () => {
    expect(McpTokenKindSchema.options).toEqual(['JOB', 'ELEMENT']);
  });

  it('McpToolDescriptor и McpToolCallRequest/Response', () => {
    const tool = McpToolDescriptorSchema.parse({
      name: 'element__image_grayscale',
      description: 'Перевод изображения в ч/б',
      inputSchema: { type: 'object', properties: { config: { type: 'object' } } },
    });
    expect(tool.name).toBe('element__image_grayscale');

    expect(McpToolCallRequestSchema.parse({ name: 'get_job_context' })).toEqual({
      name: 'get_job_context',
      arguments: {},
    });

    const resp = McpToolCallResponseSchema.parse({
      content: [{ type: 'text', text: '{"ok":true}' }],
      isError: false,
      structuredContent: { ok: true },
    });
    expect(resp.content[0]?.text).toBe('{"ok":true}');
  });

  it('AskUserInput валидирует CHOICE/QR и выставляет timeoutMin по умолчанию', () => {
    expect(
      AskUserInputSchema.parse({
        kind: 'SECRET',
        title: 'Токен бота',
        body: 'Введите токен',
        settingKey: 'telegram.botToken',
      }).timeoutMin,
    ).toBe(15);

    expect(
      AskUserInputSchema.safeParse({
        kind: 'CHOICE',
        title: 'Выбор',
        body: 'Выберите вариант',
      }).success,
    ).toBe(false);

    expect(
      AskUserInputSchema.safeParse({
        kind: 'QR',
        title: 'QR',
        body: 'Отсканируйте',
      }).success,
    ).toBe(false);
  });

  it('McpAccessTokenView и CreateMcpAccessTokenRequest/Response', () => {
    const req = CreateMcpAccessTokenRequestSchema.parse({
      label: 'Claude Desktop',
      elementKeys: ['image.grayscale'],
      expiresInDays: 30,
    });
    expect(req.elementKeys).toEqual(['image.grayscale']);
    expect(
      CreateMcpAccessTokenRequestSchema.safeParse({
        label: 'Empty',
        elementKeys: [],
      }).success,
    ).toBe(false);

    const meta = McpAccessTokenViewSchema.parse({
      id: UUID_1,
      tenantId: 'local',
      kind: 'ELEMENT',
      label: 'Claude Desktop',
      last4: 'ab12',
      jobId: null,
      elementKeys: ['image.grayscale'],
      createdAt: TS,
      expiresAt: TS,
      revokedAt: null,
      lastUsedAt: null,
    });

    const res = CreateMcpAccessTokenResponseSchema.parse({
      token: 'elsync_mcp_test_token_123456_ab12',
      meta,
    });
    expect(res.meta.last4).toBe('ab12');
  });

  it('Схемы MCP tools/list, инструментов шлюза и UserInputRequests REST', () => {
    expect(McpToolsListRequestSchema.parse({})).toEqual({});
    expect(McpToolsListRequestSchema.parse({ elementKey: 'image.grayscale' })).toEqual({
      elementKey: 'image.grayscale',
    });
    expect(McpToolsListResponseSchema.parse({ tools: [] }).tools).toEqual([]);
    expect(SearchExperienceInputSchema.parse({ query: 'bw photos' }).k).toBe(5);
    expect(ReportProgressInputSchema.parse({ stage: 'build', message: 'ok' }).stage).toBe('build');
    expect(DelegateInputSchema.parse({ agent: 'gemini_cli', task: 'i18n' }).agent).toBe(
      'gemini_cli',
    );
    expect(UserInputRequestsQuerySchema.parse({ status: 'PENDING' }).status).toBe('PENDING');
    expect(AnswerUserInputSecretRequestSchema.parse({ value: '  secret-val-1234  ' }).value).toBe(
      'secret-val-1234',
    );
    expect(
      AnswerUserInputSecretResponseSchema.parse({ secretId: UUID_1, last4: '1234' }).last4,
    ).toBe('1234');
  });
});
