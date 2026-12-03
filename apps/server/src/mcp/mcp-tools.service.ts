import { accessSync, constants, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AgentPromptSchema,
  AskUserInputSchema,
  DelegateInputSchema,
  ElementInvokeRequestSchema,
  GetJobContextInputSchema,
  ReportProgressInputSchema,
  RunPreviewInputSchema,
  SearchExperienceInputSchema,
  SettingDefinitionSchema,
  UpdateRoutineGraphInputSchema,
  UpdateWorkflowGraphInputSchema,
  canonicalNodeKey,
  migrateGraphV2toV1,
  nodeMcpToolName,
  nodeMcpToolNames,
  workflowVersionFromRoutine,
  type AgentMessage,
  type ElementCatalogItem,
  type ElementManifest,
  type JsonSchema,
  type McpToolCallRequest,
  type McpToolCallResponse,
  type McpToolDescriptor,
  type McpToolsListRequest,
  type McpToolsListResponse,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { RequestOrigin } from '../auth/auth.types.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { zodIssues } from '../common/zod-validation.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_OWNER_USER_ID } from '../database/seed-database.js';
import { NodeInvoker } from '../nodes/node-invoker.service.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import type { NodeDefinition as ElementDefinition, Prisma } from '../generated/prisma/client.js';
import { MemoryService } from '../memory/memory.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import { wrapExternalData } from '../security/external-data.js';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { SETTING_DEFINITIONS_DIR } from '../settings/setting-definitions.js';
import { SettingsService } from '../settings/settings.service.js';
import type { VerifiedMcpToken } from './mcp-token.service.js';
import { MCP_PREVIEW_RUNNER, type McpPreviewRunner } from './preview-runner.js';
import { UserInputRequestsService } from './user-input-requests.service.js';

const JOB_TOOL_DESCRIPTORS: readonly McpToolDescriptor[] = [
  {
    name: 'get_job_context',
    description:
      'Возвращает контекст текущей задачи: задачу, папку, текущий граф рутины, каталог элементов и определения настроек (без значений секретов).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'search_experience',
    description:
      'Поиск похожего опыта в векторной памяти Qdrant (tenant-фильтр применяется принудительно).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 2000 },
        kinds: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'routine_prompt',
              'routine_architecture',
              'element_description',
              'setting_recipe',
              'alert_resolution',
            ],
          },
        },
        k: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_workflow_graph',
    description:
      'Валидирует WorkflowGraph (schemaVersion: 2, DAG, порты, configSchema), сохраняет DEMO-версию сценария и отправляет событие workflow.graph.updated.',
    inputSchema: {
      type: 'object',
      properties: {
        graph: {
          type: 'object',
          description: 'Объект WorkflowGraph (schemaVersion: 2, nodes, edges)',
        },
      },
      required: ['graph'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_routine_graph',
    description:
      '[Deprecated alias для update_workflow_graph] Валидирует RoutineGraph (schemaVersion: 1, nodes, edges, triggers) и сохраняет DEMO-версию сценария.',
    inputSchema: {
      type: 'object',
      properties: {
        graph: {
          type: 'object',
          description: 'Объект RoutineGraph (schemaVersion: 1, nodes, edges, triggers)',
        },
      },
      required: ['graph'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_user',
    description:
      'Создаёт карточку запроса пользователю (TEXT/SECRET/QR/CONFIRM/CHOICE/FOLDER_PICK/OAUTH_CONNECT/INSTRUCTIONS) и ждёт ответа. Для SECRET возвращает только secret://<id>.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [
            'TEXT',
            'SECRET',
            'QR',
            'CONFIRM',
            'CHOICE',
            'FOLDER_PICK',
            'OAUTH_CONNECT',
            'INSTRUCTIONS',
          ],
        },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        body: { type: 'string', maxLength: 20000 },
        options: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1 },
              label: { type: 'string', minLength: 1 },
            },
            required: ['id', 'label'],
            additionalProperties: false,
          },
        },
        settingKey: { type: 'string' },
        qrPayload: { type: 'string', minLength: 1 },
        timeoutMin: { type: 'integer', minimum: 1, maximum: 120, default: 15 },
      },
      required: ['kind', 'title', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'define_setting',
    description:
      'Валидирует SettingDefinition и записывает config/settings/definitions/<key>.json в worktree текущей задачи.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        group: { type: 'string' },
        label: {
          type: 'object',
          properties: { ru: { type: 'string' }, en: { type: 'string' } },
          required: ['ru', 'en'],
        },
        help: {
          type: 'object',
          properties: { ru: { type: 'string' }, en: { type: 'string' } },
          required: ['ru', 'en'],
        },
        type: { type: 'string', enum: ['string', 'secret', 'number', 'boolean', 'select', 'json'] },
        options: { type: 'array', items: { type: 'string' } },
        required: { type: 'boolean' },
        origin: { type: 'string', enum: ['BUILTIN', 'GENERATED'] },
      },
      required: ['key', 'group', 'label', 'type', 'required'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_secret_value_for_test',
    description:
      'ЗАПРЕЩЁН (§10.3). Расшифрованные значения секретов никогда не выдаются агенту; используйте моки в тестах.',
    inputSchema: {
      type: 'object',
      properties: {
        secretRef: { type: 'string' },
        purpose: { type: 'string' },
      },
      required: ['secretRef', 'purpose'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_preview',
    description: 'Запускает DEMO-прогон рутины в превью-инстансе (реализуется в Фазе 4).',
    inputSchema: {
      type: 'object',
      properties: {
        reprocess: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'report_progress',
    description: 'Публикует сообщение прогресса (AgentMessage kind=progress) в ленту задачи UI.',
    inputSchema: {
      type: 'object',
      properties: {
        stage: { type: 'string', minLength: 1, maxLength: 100 },
        message: { type: 'string', minLength: 1, maxLength: 10000 },
      },
      required: ['stage', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'delegate',
    description: 'Делегирует read-only подзадачу субагенту (gemini_cli или ollama).',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['gemini_cli', 'ollama'] },
        task: { type: 'string', minLength: 1, maxLength: 20000 },
        files: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      required: ['agent', 'task'],
      additionalProperties: false,
    },
  },
];

const JOB_TOOL_NAMES = new Set(JOB_TOOL_DESCRIPTORS.map((t) => t.name));

function buildDefaultElementInputSchema(manifest: ElementManifest): JsonSchema {
  return {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...manifest.inputKinds] },
      data: {},
      files: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            uri: { type: 'string' },
            mime: { type: 'string' },
            sizeBytes: { type: 'integer' },
            sha256: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['uri', 'mime', 'sizeBytes', 'sha256', 'name'],
        },
      },
      meta: { type: 'object' },
    },
    required: ['kind'],
  };
}

/** Инструмент узла: `node__<key>` (V3) или переходный `element__<key>` (до V3-28). */
function isNodeToolName(name: string): boolean {
  return name.startsWith('node__') || name.startsWith('element__');
}

function toElementToolDescriptor(manifest: ElementManifest): McpToolDescriptor {
  return {
    name: nodeMcpToolName(manifest.key),
    description: `${manifest.name.ru} (${manifest.key}@${manifest.version}): ${manifest.description.en}`,
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          description: 'Опциональная semver-версия (по умолчанию последняя PUBLISHED)',
        },
        config: manifest.configSchema,
        input: manifest.inputSchema ?? buildDefaultElementInputSchema(manifest),
      },
      required: ['config', 'input'],
      additionalProperties: false,
    },
  };
}

function toToolResponse(payload: Record<string, unknown>, isError = false): McpToolCallResponse {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError,
    structuredContent: payload,
  };
}

function isExecutableFile(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Серверная реализация инструментов MCP-шлюза (§3.2.1, §10.3, T08b):
 * - JOB-токен: 9 инструментов оркестрации + опубликованные манипуляторы (`exposure.mcp = true`);
 * - ELEMENT-токен (NODE в БД): только `node__<key>` (переходный алиас `element__<key>`) из `token.elementKeys`;
 * - аудит каждого вызова в `AuditLog` с корректной атрибуцией актора.
 */
@Injectable()
export class McpToolsService {
  private readonly logger = new Logger(McpToolsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly elements: NodeRegistry,
    private readonly invoker: NodeInvoker,
    private readonly routines: WorkflowsService,
    private readonly memory: MemoryService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeService,
    private readonly userInputRequests: UserInputRequestsService,
    @Optional()
    @Inject(MCP_PREVIEW_RUNNER)
    private readonly previewRunner?: McpPreviewRunner | null,
  ) {}

  async listTools(
    token: VerifiedMcpToken,
    request: McpToolsListRequest = {},
  ): Promise<McpToolsListResponse> {
    const started = Date.now();
    let ok = false;
    let errorCode: string | undefined;

    const requestedKey =
      request.elementKey !== undefined ? canonicalNodeKey(request.elementKey) : undefined;
    try {
      if (
        token.kind === 'ELEMENT' &&
        requestedKey !== undefined &&
        !token.elementKeys.includes(requestedKey)
      ) {
        throw new ElsyncError(
          'MCP_ELEMENT_FORBIDDEN',
          `Токен MCP не имеет доступа к элементу ${request.elementKey}`,
          { elementKey: request.elementKey },
          { status: 403 },
        );
      }

      const filterKeys =
        token.kind === 'ELEMENT'
          ? requestedKey
            ? [requestedKey]
            : token.elementKeys
          : requestedKey
            ? [requestedKey]
            : undefined;

      const manipulators = await this.findMcpManipulators(token.tenantId, filterKeys);
      const elementDescriptors = manipulators.map((item) => toElementToolDescriptor(item.manifest));

      const tools: McpToolDescriptor[] =
        token.kind === 'JOB' && request.elementKey === undefined
          ? [...JOB_TOOL_DESCRIPTORS, ...elementDescriptors]
          : elementDescriptors;

      ok = true;
      return { tools };
    } catch (error) {
      errorCode = error instanceof ElsyncError ? error.code : 'MCP_TOOLS_LIST_FAILED';
      throw error;
    } finally {
      await this.recordAudit(token, 'mcp.tools.list', 'mcp_gateway', {
        mcpTokenId: token.id,
        tokenKind: token.kind,
        ...(request.elementKey !== undefined && { elementKey: request.elementKey }),
        ok,
        ...(errorCode !== undefined && { errorCode }),
        durationMs: Math.max(0, Date.now() - started),
      });
    }
  }

  async callTool(
    token: VerifiedMcpToken,
    request: McpToolCallRequest,
    signal?: AbortSignal,
  ): Promise<McpToolCallResponse> {
    const started = Date.now();
    let ok = false;
    let errorCode: string | undefined;
    let elementKeyForAudit: string | undefined;

    try {
      if (token.kind === 'ELEMENT') {
        if (!isNodeToolName(request.name)) {
          throw new ElsyncError(
            'MCP_TOOL_FORBIDDEN',
            `Токен ELEMENT не имеет доступа к инструменту ${request.name}`,
            { tool: request.name },
            { status: 403 },
          );
        }
        const res = await this.callElementTool(token, request.name, request.arguments, (key) => {
          elementKeyForAudit = key;
        });
        ok = !(res.isError ?? false);
        return res;
      }

      // JOB token
      const jobId = token.jobId;
      if (!jobId) {
        throw new ElsyncError('MCP_TOKEN_INVALID', 'У JOB-токена отсутствует jobId', undefined, {
          status: 401,
        });
      }

      if (isNodeToolName(request.name)) {
        const res = await this.callElementTool(token, request.name, request.arguments, (key) => {
          elementKeyForAudit = key;
        });
        ok = !(res.isError ?? false);
        return res;
      }

      if (!JOB_TOOL_NAMES.has(request.name)) {
        throw new ElsyncError(
          'MCP_TOOL_NOT_FOUND',
          `Неизвестный инструмент MCP: ${request.name}`,
          { tool: request.name },
          { status: 404 },
        );
      }

      const res = await this.dispatchJobTool(token, jobId, request.name, request.arguments, signal);
      ok = !(res.isError ?? false);
      return res;
    } catch (error) {
      errorCode = error instanceof ElsyncError ? error.code : 'MCP_TOOL_FAILED';
      throw error;
    } finally {
      await this.recordAudit(token, 'mcp.tool.call', `mcp_tool:${request.name}`, {
        mcpTokenId: token.id,
        tokenKind: token.kind,
        tool: request.name,
        ...(elementKeyForAudit !== undefined && { elementKey: elementKeyForAudit }),
        ok,
        ...(errorCode !== undefined && { errorCode }),
        durationMs: Math.max(0, Date.now() - started),
      });
    }
  }

  private async dispatchJobTool(
    token: VerifiedMcpToken,
    jobId: string,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResponse> {
    switch (name) {
      case 'request_secret_value_for_test':
        throw new ElsyncError(
          'MCP_SECRET_VALUE_FORBIDDEN',
          'Доступ к расшифрованным значениям секретов запрещён (§10.3): используйте моки в тестах и ссылки secret://<id>, а живые прогоны выполняются только внутри превью-инстанса',
          { tool: name },
          { status: 403 },
        );
      case 'get_job_context':
        return this.handleGetJobContext(token.tenantId, jobId, args);
      case 'search_experience':
        return this.handleSearchExperience(token.tenantId, args);
      case 'update_workflow_graph':
        return this.handleUpdateWorkflowGraph(token, jobId, args);
      case 'update_routine_graph':
        return this.handleUpdateRoutineGraph(token, jobId, args);
      case 'ask_user':
        return this.handleAskUser(token, jobId, args, signal);
      case 'define_setting':
        return this.handleDefineSetting(token.tenantId, jobId, args);
      case 'run_preview':
        return this.handleRunPreview(token.tenantId, jobId, args);
      case 'report_progress':
        return this.handleReportProgress(token.tenantId, jobId, args);
      case 'delegate':
        return this.handleDelegate(token.tenantId, jobId, args);
      default:
        throw new ElsyncError(
          'MCP_TOOL_NOT_FOUND',
          `Неизвестный инструмент MCP: ${name}`,
          { tool: name },
          { status: 404 },
        );
    }
  }

  private async handleGetJobContext(
    tenantId: string,
    jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    this.parseArgs(GetJobContextInputSchema, args, 'get_job_context');

    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      include: { worktree: true },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.workflowId ?? prompt.routineId ?? job.worktree?.workflowId ?? null;

    const routineDetail = routineId ? await this.routines.getDetail(tenantId, routineId) : null;
    const folderId = prompt.folderId ?? routineDetail?.routine.folderId ?? null;
    const folder = folderId
      ? await this.prisma.folder.findFirst({ where: { id: folderId, tenantId } })
      : null;

    const [elements, settingDefinitions, settingValues] = await Promise.all([
      this.elements.listCatalog(tenantId),
      this.settings.listDefinitions(tenantId),
      this.settings.listValues(tenantId),
    ]);

    const currentVersion = routineDetail
      ? (routineDetail.draftVersion ?? routineDetail.publishedVersion)
      : null;

    const payload: Record<string, unknown> = {
      job: {
        id: job.id,
        kind: job.kind,
        status: job.status,
        prompt,
        nodeKey: job.nodeKey,
        worktree: job.worktree
          ? {
              id: job.worktree.id,
              kind: job.worktree.kind,
              branch: job.worktree.branch,
              path: job.worktree.path,
              baseCommit: job.worktree.baseCommit,
              routineId: job.worktree.workflowId,
            }
          : null,
      },
      folder: folder ? { id: folder.id, name: folder.name, parentId: folder.parentId } : null,
      routine: routineDetail ? routineDetail.routine : null,
      currentVersionId: currentVersion?.id ?? null,
      currentGraph: currentVersion?.graph ?? null,
      elements,
      settingDefinitions,
      // Значения секретов сюда не попадают никогда — только флаг isSet и метаданные SettingValueView (last4).
      settingValues: settingValues.map((v) => ({
        ...v,
        value: v.type === 'secret' ? null : v.value,
      })),
    };

    return toToolResponse(payload);
  }

  private async handleSearchExperience(
    tenantId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(SearchExperienceInputSchema, args, 'search_experience');

    try {
      const hits = await this.memory.searchByText({
        tenantId,
        query: input.query,
        ...(input.kinds !== undefined && { kinds: input.kinds }),
        limit: input.k,
      });

      const items = hits.map((hit) => ({
        id: hit.id,
        score: hit.score,
        kind: hit.payload.kind,
        ref: hit.payload.ref,
        wrappedData: wrapExternalData({
          source: 'experience_qdrant',
          id: hit.id,
          content: JSON.stringify({
            kind: hit.payload.kind,
            title: hit.payload.title,
            text: hit.payload.text,
            ...(hit.payload.graph_summary !== undefined && {
              graphSummary: hit.payload.graph_summary,
            }),
          }),
        }),
      }));

      return toToolResponse({ hits: items });
    } catch (error) {
      return toToolResponse(
        {
          ok: false,
          code: error instanceof ElsyncError ? error.code : 'MEMORY_SEARCH_UNAVAILABLE',
          message: describeError(error),
          hits: [],
        },
        true,
      );
    }
  }

  private async handleUpdateWorkflowGraph(
    token: VerifiedMcpToken,
    jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(UpdateWorkflowGraphInputSchema, args, 'update_workflow_graph');

    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId: token.tenantId },
      include: { worktree: { select: { workflowId: true, branch: true } } },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    const prompt = AgentPromptSchema.parse(job.prompt);
    const workflowId = prompt.workflowId ?? prompt.routineId ?? job.worktree?.workflowId;
    if (!workflowId) {
      throw new ElsyncError(
        'JOB_HAS_NO_ROUTINE',
        'У агентской задачи нет привязанного сценария для обновления графа',
        { jobId, kind: job.kind },
        { status: 400 },
      );
    }

    const legacyGraph = migrateGraphV2toV1(input.graph);
    const version = await this.routines.saveDraftGraph(
      token.tenantId,
      workflowId,
      legacyGraph,
      this.buildAuditActor(token),
      {
        status: 'DEMO',
        gitBranch: job.worktree?.branch ?? null,
      },
    );

    return toToolResponse({
      ok: true,
      workflowId,
      routineId: workflowId,
      version: workflowVersionFromRoutine(version),
    });
  }

  private async handleUpdateRoutineGraph(
    token: VerifiedMcpToken,
    jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(UpdateRoutineGraphInputSchema, args, 'update_routine_graph');

    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId: token.tenantId },
      include: { worktree: { select: { workflowId: true, branch: true } } },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.workflowId ?? prompt.routineId ?? job.worktree?.workflowId;
    if (!routineId) {
      throw new ElsyncError(
        'JOB_HAS_NO_ROUTINE',
        'У агентской задачи нет привязанной рутины для обновления графа',
        { jobId, kind: job.kind },
        { status: 400 },
      );
    }

    const version = await this.routines.saveDraftGraph(
      token.tenantId,
      routineId,
      input.graph,
      this.buildAuditActor(token),
      {
        status: 'DEMO',
        gitBranch: job.worktree?.branch ?? null,
      },
    );

    return toToolResponse({ ok: true, routineId, version });
  }

  private async handleAskUser(
    token: VerifiedMcpToken,
    jobId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(AskUserInputSchema, args, 'ask_user');
    const result = await this.userInputRequests.createAndWait(
      token.tenantId,
      jobId,
      input,
      this.buildAuditActor(token),
      signal,
    );

    if (!result.ok) {
      return toToolResponse(
        {
          ok: false,
          status: result.status,
          message: result.message,
        },
        true,
      );
    }

    if (input.kind === 'SECRET') {
      return toToolResponse({ secretRef: result.secretRef ?? '' });
    }

    return toToolResponse({
      status: result.status,
      answer: result.answer ?? null,
    });
  }

  private async handleDefineSetting(
    tenantId: string,
    jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const candidate =
      typeof args === 'object' &&
      args !== null &&
      !Array.isArray(args) &&
      args['origin'] === undefined
        ? { ...args, origin: 'GENERATED' }
        : args;
    const parsed = SettingDefinitionSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new ElsyncError(
        'SETTING_DEFINITION_INVALID',
        'Определение настройки не соответствует SettingDefinition',
        { issues: zodIssues(parsed.error) },
        { status: 400 },
      );
    }
    const def = parsed.data;

    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      include: { worktree: { select: { path: true } } },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }
    if (!job.worktree?.path) {
      throw new ElsyncError(
        'WORKTREE_NOT_FOUND',
        'У агентской задачи отсутствует worktree для записи определения настройки',
        { jobId },
        { status: 404 },
      );
    }

    const dir = path.resolve(job.worktree.path, SETTING_DEFINITIONS_DIR);
    const relPath = `${SETTING_DEFINITIONS_DIR}/${def.key}.json`;
    const filePath = path.resolve(dir, `${def.key}.json`);
    if (!filePath.startsWith(`${dir}${path.sep}`)) {
      throw new ElsyncError(
        'SETTING_DEFINITION_INVALID',
        'Недопустимый путь для определения настройки',
        { key: def.key },
        { status: 400 },
      );
    }

    await mkdir(dir, { recursive: true });
    await writeFile(filePath, `${JSON.stringify(def, null, 2)}\n`, 'utf8');

    return toToolResponse({ ok: true, path: relPath, definition: def });
  }

  private async handleRunPreview(
    tenantId: string,
    jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(RunPreviewInputSchema, args, 'run_preview');
    if (!this.previewRunner) {
      return toToolResponse(
        {
          ok: false,
          code: 'PREVIEW_NOT_AVAILABLE',
          message: 'Preview instance is not available yet (will be provided in Phase 4)',
        },
        true,
      );
    }

    const result = await this.previewRunner.runPreview({
      tenantId,
      jobId,
      ...(input.reprocess !== undefined && { reprocess: input.reprocess }),
    });
    return toToolResponse(result as unknown as Record<string, unknown>, !result.ok);
  }

  private async handleReportProgress(
    tenantId: string,
    jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(ReportProgressInputSchema, args, 'report_progress');

    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      select: { id: true, nodeKey: true },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    const cleanStage = SecretScrubber.scrubString(input.stage);
    const cleanMessage = SecretScrubber.scrubString(input.message);

    const row = await this.prisma.agentMessage.create({
      data: {
        tenantId,
        jobId,
        nodeKey: job.nodeKey,
        role: 'agent',
        kind: 'progress',
        content: { stage: cleanStage, message: cleanMessage } as Prisma.InputJsonValue,
      },
    });

    const dto: AgentMessage = {
      id: row.id,
      jobId: row.jobId,
      ...(row.nodeKey !== null && { nodeId: row.nodeKey }),
      role: 'agent',
      kind: 'progress',
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    };
    this.realtime.publish(tenantId, 'agent.message', dto, { jobId });

    return toToolResponse({ ok: true, messageId: row.id, stage: cleanStage });
  }

  private async handleDelegate(
    tenantId: string,
    _jobId: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResponse> {
    const input = this.parseArgs(DelegateInputSchema, args, 'delegate');

    if (input.agent === 'gemini_cli') {
      const configuredBin = process.env['ELSYNC_GEMINI_BIN']?.trim();
      const dbAgent = await this.prisma.cliAgent.findFirst({
        where: { tenantId, type: 'GEMINI_CLI' },
        select: { binPath: true },
      });
      const candidate = configuredBin || dbAgent?.binPath;
      if (!candidate || !isExecutableFile(candidate)) {
        return toToolResponse(
          {
            ok: false,
            code: 'DELEGATE_NOT_CONFIGURED',
            agent: input.agent,
            message: 'Субагент gemini_cli не настроен (бинарь не задан или недоступен)',
          },
          true,
        );
      }
      return toToolResponse(
        {
          ok: false,
          code: 'DELEGATE_NOT_CONFIGURED',
          agent: input.agent,
          message: 'Выполнение gemini_cli в read-only режиме делегирования не активировано',
        },
        true,
      );
    }

    const ollamaBin = process.env['ELSYNC_OLLAMA_BIN']?.trim();
    if (!ollamaBin || !isExecutableFile(ollamaBin)) {
      return toToolResponse(
        {
          ok: false,
          code: 'DELEGATE_NOT_CONFIGURED',
          agent: input.agent,
          message: 'Субагент ollama не настроен (бинарь не задан или недоступен)',
        },
        true,
      );
    }
    return toToolResponse(
      {
        ok: false,
        code: 'DELEGATE_NOT_CONFIGURED',
        agent: input.agent,
        message: 'Локальное делегирование через ollama CLI не активировано',
      },
      true,
    );
  }

  private async callElementTool(
    token: VerifiedMcpToken,
    toolName: string,
    args: Record<string, unknown>,
    onResolvedKey: (key: string) => void,
  ): Promise<McpToolCallResponse> {
    const filterKeys = token.kind === 'ELEMENT' ? token.elementKeys : undefined;
    const manipulators = await this.findMcpManipulators(token.tenantId, filterKeys);
    const matched = manipulators.find((m) => nodeMcpToolNames(m.manifest.key).includes(toolName));

    if (!matched) {
      if (token.kind === 'ELEMENT') {
        throw new ElsyncError(
          'MCP_TOOL_FORBIDDEN',
          `Инструмент ${toolName} недоступен для данного токена MCP`,
          { tool: toolName },
          { status: 403 },
        );
      }
      throw new ElsyncError(
        'MCP_TOOL_NOT_FOUND',
        `Опубликованный MCP-манипулятор для ${toolName} не найден`,
        { tool: toolName },
        { status: 404 },
      );
    }

    onResolvedKey(matched.manifest.key);

    const parsed = ElementInvokeRequestSchema.safeParse(args);
    if (!parsed.success) {
      throw new ElsyncError(
        'ELEMENT_INPUT_INVALID',
        `Некорректные аргументы инструмента ${toolName}`,
        { issues: zodIssues(parsed.error) },
        { status: 400 },
      );
    }

    const origin: RequestOrigin = {
      tenantId: token.tenantId,
      userId: token.createdByUserId ?? LOCAL_OWNER_USER_ID,
      sourceType: 'mcp',
      triggeredAt: new Date().toISOString(),
    };

    const result = await this.invoker.invoke(origin, matched.manifest.key, parsed.data, 'mcp');
    return toToolResponse(result as unknown as Record<string, unknown>);
  }

  private async findMcpManipulators(
    tenantId: string,
    filterKeys?: readonly string[],
  ): Promise<ElementCatalogItem[]> {
    if (filterKeys && filterKeys.length === 0) return [];
    const rows = await this.prisma.nodeDefinition.findMany({
      where: {
        tenantId,
        kind: 'ACTION',
        status: 'PUBLISHED',
        exposeMcp: true,
        ...(filterKeys !== undefined && { key: { in: [...filterKeys] } }),
      },
      orderBy: [{ key: 'asc' }, { createdAt: 'desc' }],
    });

    const latestByKey = new Map<string, ElementDefinition>();
    for (const row of rows) {
      if (!latestByKey.has(row.key)) {
        latestByKey.set(row.key, row);
      }
    }
    return [...latestByKey.values()].map((row) => this.elements.toCatalogItem(row));
  }

  private parseArgs<T>(
    schema: {
      safeParse: (
        v: unknown,
      ) => { success: true; data: T } | { success: false; error: Parameters<typeof zodIssues>[0] };
    },
    args: unknown,
    tool: string,
  ): T {
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      throw new ElsyncError(
        'MCP_TOOL_INVALID_INPUT',
        `Некорректные аргументы инструмента ${tool}`,
        { tool, issues: zodIssues(parsed.error) },
        { status: 400 },
      );
    }
    return parsed.data;
  }

  private buildAuditActor(token: VerifiedMcpToken): AuditActor {
    if (token.kind === 'JOB' && token.jobId) {
      return {
        agentJobId: token.jobId,
        ...(token.createdByUserId !== null && { userId: token.createdByUserId }),
      };
    }
    return {
      userId: token.createdByUserId ?? LOCAL_OWNER_USER_ID,
    };
  }

  private async recordAudit(
    token: VerifiedMcpToken,
    action: string,
    target: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.audit.record({
        tenantId: token.tenantId,
        actor: this.buildAuditActor(token),
        action,
        target,
        details,
      });
    } catch (error) {
      this.logger.warn(`Не удалось записать AuditLog ${action}: ${describeError(error)}`);
    }
  }
}
