import { z } from 'zod';
import { UserInputKindSchema } from './agent.js';
import {
  ElementKeySchema,
  IdSchema,
  IsoDateTimeSchema,
  JsonSchemaSchema,
  NamespaceSchema,
  TenantIdSchema,
} from './common.js';
import { ExperienceKindSchema } from './memory.js';
import { RoutineGraphSchema } from './routine.js';
import { NodeKeySchema } from './node.js';
import { NodeOutputSchema } from './execution-data.js';
import { WorkflowGraphSchema } from './workflow.js';
import { SettingDefinitionSchema, SettingKeySchema } from './settings.js';

/**
 * Тип токена MCP (≡ Prisma `McpTokenKind`, §10.3).
 * @deprecated V2 — используйте `McpTokenKindV3Schema` (V3, снимается в V3-28).
 */
export const McpTokenKindSchema = z.enum(['JOB', 'ELEMENT']);
/** @deprecated V2 — используйте `McpTokenKindV3` (V3, снимается в V3-28). */
export type McpTokenKind = z.infer<typeof McpTokenKindSchema>;

/** Описание MCP-инструмента (`tools/list`, протокол `2025-06-18`). */
export const McpToolDescriptorSchema = z.strictObject({
  name: z.string().min(1).max(128),
  description: z.string(),
  inputSchema: JsonSchemaSchema,
});
export type McpToolDescriptor = z.infer<typeof McpToolDescriptorSchema>;

export const McpToolsListRequestSchema = z.strictObject({
  elementKey: ElementKeySchema.optional(),
});
export type McpToolsListRequest = z.infer<typeof McpToolsListRequestSchema>;

export const McpToolsListResponseSchema = z.strictObject({
  tools: z.array(McpToolDescriptorSchema),
});
export type McpToolsListResponse = z.infer<typeof McpToolsListResponseSchema>;

export const McpToolCallRequestSchema = z.strictObject({
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).default({}),
});
export type McpToolCallRequest = z.infer<typeof McpToolCallRequestSchema>;

export const McpToolContentBlockSchema = z.strictObject({
  type: z.literal('text'),
  text: z.string(),
});
export type McpToolContentBlock = z.infer<typeof McpToolContentBlockSchema>;

export const McpToolCallResponseSchema = z.strictObject({
  content: z.array(McpToolContentBlockSchema),
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});
export type McpToolCallResponse = z.infer<typeof McpToolCallResponseSchema>;

/** Входные параметры MCP-инструмента `ask_user` (§10.3). */
export const AskUserInputSchema = z
  .strictObject({
    kind: UserInputKindSchema,
    title: z.string().trim().min(1).max(200),
    body: z.string().max(20_000),
    options: z
      .array(z.strictObject({ id: z.string().min(1), label: z.string().min(1) }))
      .optional(),
    settingKey: SettingKeySchema.optional(),
    qrPayload: z.string().min(1).optional(),
    timeoutMin: z.int().min(1).max(120).default(15),
  })
  .superRefine((input, ctx) => {
    if (input.kind === 'CHOICE' && (input.options?.length ?? 0) === 0) {
      ctx.addIssue({ code: 'custom', message: 'CHOICE требует options', path: ['options'] });
    }
    if (input.kind === 'QR' && input.qrPayload === undefined) {
      ctx.addIssue({ code: 'custom', message: 'QR требует qrPayload', path: ['qrPayload'] });
    }
  });
export type AskUserInput = z.infer<typeof AskUserInputSchema>;

/** Метаданные токена доступа MCP; plaintext отдаётся один раз при создании. */
export const McpAccessTokenViewSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  kind: McpTokenKindSchema,
  label: z.string().nullable(),
  last4: z.string().length(4).nullable(),
  jobId: IdSchema.nullable(),
  elementKeys: z.array(ElementKeySchema),
  /** V2 (U02/U07): область scoped-токена внешнего шлюза. */
  namespace: z.string().nullable().optional(),
  scopes: z.array(z.string().min(1).max(200)).optional(),
  createdAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  revokedAt: IsoDateTimeSchema.nullable(),
  lastUsedAt: IsoDateTimeSchema.nullable(),
});
export type McpAccessTokenView = z.infer<typeof McpAccessTokenViewSchema>;

/** Выпуск токена внешнего элемента в Настройках (`POST /mcp-tokens`, admin). */
export const CreateMcpAccessTokenRequestSchema = z.strictObject({
  label: z.string().trim().min(1).max(120),
  elementKeys: z.array(ElementKeySchema).min(1).max(100),
  expiresInDays: z.int().min(1).max(3650).optional(),
});
export type CreateMcpAccessTokenRequest = z.infer<typeof CreateMcpAccessTokenRequestSchema>;

export const CreateMcpAccessTokenResponseSchema = z.strictObject({
  token: z.string().min(16),
  meta: McpAccessTokenViewSchema,
});
export type CreateMcpAccessTokenResponse = z.infer<typeof CreateMcpAccessTokenResponseSchema>;

// ── Входные схемы MCP-инструментов (§10.3) ───────────────────────────

export const GetJobContextInputSchema = z.strictObject({});
export type GetJobContextInput = z.infer<typeof GetJobContextInputSchema>;

export const SearchExperienceInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(2_000),
  kinds: z.array(ExperienceKindSchema).min(1).optional(),
  k: z.int().min(1).max(20).default(5),
});
export type SearchExperienceInput = z.infer<typeof SearchExperienceInputSchema>;

/** @deprecated V2 — используйте `UpdateWorkflowGraphInputSchema` (V3, снимается в V3-28). */
export const UpdateRoutineGraphInputSchema = z.strictObject({
  graph: RoutineGraphSchema,
});
export type UpdateRoutineGraphInput = z.infer<typeof UpdateRoutineGraphInputSchema>;

export const DefineSettingInputSchema = SettingDefinitionSchema;
export type DefineSettingInput = z.infer<typeof DefineSettingInputSchema>;

export const RequestSecretValueForTestInputSchema = z.strictObject({
  secretRef: z.string().min(1),
  purpose: z.string().min(1),
});
export type RequestSecretValueForTestInput = z.infer<typeof RequestSecretValueForTestInputSchema>;

export const RunPreviewInputSchema = z.strictObject({
  reprocess: z.boolean().optional(),
});
export type RunPreviewInput = z.infer<typeof RunPreviewInputSchema>;

export const ReportProgressInputSchema = z.strictObject({
  stage: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(10_000),
});
export type ReportProgressInput = z.infer<typeof ReportProgressInputSchema>;

/** @deprecated V2: субагенты-CLI; с V3-19 делегирование идёт по уровням (`SubagentRouterService`). */
export const DelegateAgentKindSchema = z.enum(['gemini_cli', 'ollama']);
export type DelegateAgentKind = z.infer<typeof DelegateAgentKindSchema>;

/**
 * MCP `delegate` (V3-19): read-only подзадача субагенту по уровням Tier 1 → 2 → 3 с автоэскалацией.
 * Ответ — текст или JSON по `outputSchema` (невалидный ответ = эскалация).
 */
export const DelegateInputSchema = z.strictObject({
  task: z.string().trim().min(1).max(20_000),
  /** Подпись плашки: `summarize`, `ocr`, `rag_search`, `quickjs_eval` … */
  tool: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
    .default('delegate'),
  /** С какого уровня начать (по умолчанию — Tier 1, $0). */
  startTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  /** JSON Schema ответа (Structured Outputs). */
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  /** @deprecated V2-поле: игнорируется (уровень выбирает роутер). */
  agent: DelegateAgentKindSchema.optional(),
  files: z.array(z.string().min(1).max(500)).max(50).optional(),
});
export type DelegateInput = z.infer<typeof DelegateInputSchema>;

// ── V3 (spec §10.1–10.3): токены узлов, вызов Action, правило артефактов ──

/** Тип MCP-токена V3 (V2 — `McpTokenKind` с `ELEMENT`, до миграции 🔒 V3-05). */
export const McpTokenKindV3Schema = z.enum(['JOB', 'NODE']);
export type McpTokenKindV3 = z.infer<typeof McpTokenKindV3Schema>;

/** Мосты V2 ↔ V3 для `mcp_token_kind` (enum БД — V3 с 🔒 V3-05). */
export function mcpTokenKindToV3(kind: McpTokenKind): McpTokenKindV3 {
  return kind === 'ELEMENT' ? 'NODE' : kind;
}
export function mcpTokenKindFromV3(kind: McpTokenKindV3): McpTokenKind {
  return kind === 'NODE' ? 'ELEMENT' : kind;
}

/** `update_workflow_graph` (ex-`update_routine_graph`). */
export const UpdateWorkflowGraphInputSchema = z.strictObject({
  graph: WorkflowGraphSchema,
});
export type UpdateWorkflowGraphInput = z.infer<typeof UpdateWorkflowGraphInputSchema>;

/** Внешним клиентам (REST/MCP) запрещены `file://`/`binary.uri` → 403 (spec §10.3). */
export const ARTIFACT_PATH_FORBIDDEN = 'ARTIFACT_PATH_FORBIDDEN';

/** Пути (JSON-path) к `file://`-строкам и `binary` во входе внешнего клиента; пусто — вход чист. */
export function findForbiddenArtifactPaths(value: unknown, path = '$'): string[] {
  if (typeof value === 'string') {
    return /^\s*file:/i.test(value) ? [path] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => findForbiddenArtifactPaths(v, `${path}[${i}]`));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) =>
      k === 'binary' ? [`${path}.binary`] : findForbiddenArtifactPaths(v, `${path}.${k}`),
    );
  }
  return [];
}

const ExternalItemSchema = z.strictObject({ json: z.record(z.string(), z.unknown()) });

/** `POST /actions/:slug/invoke`: inline `json` (≤ 256 КБ) или `artifactIds` из `/artifacts/upload`. */
export const ActionInvokeRequestSchema = z
  .strictObject({
    version: z.string().min(1).optional(),
    config: z.record(z.string(), z.unknown()).default({}),
    namespace: NamespaceSchema.optional(),
    items: z.array(ExternalItemSchema).max(1000).optional(),
    artifactIds: z.array(IdSchema).max(100).optional(),
  })
  .superRefine((req, ctx) => {
    if ((req.items === undefined) === (req.artifactIds === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'нужно ровно одно из items или artifactIds',
        path: ['items'],
      });
    }
    for (const path of findForbiddenArtifactPaths({ config: req.config, items: req.items })) {
      ctx.addIssue({
        code: 'custom',
        message: `${path}: file:// и binary внешним клиентам запрещены — используйте artifactId`,
        params: { code: ARTIFACT_PATH_FORBIDDEN },
        path: ['items'],
      });
    }
  });
export type ActionInvokeRequest = z.infer<typeof ActionInvokeRequestSchema>;

export const ActionInvokeResponseSchema = z.union([
  z.strictObject({
    invocationId: IdSchema,
    outputs: NodeOutputSchema,
    durationMs: z.int().nonnegative(),
  }),
  /** `executionModel: 'async_job'` → статус по `GET /jobs/:jobId`. */
  z.strictObject({ jobId: IdSchema }),
]);
export type ActionInvokeResponse = z.infer<typeof ActionInvokeResponseSchema>;

/** `POST /artifacts/upload` → ссылка внутри `tenantId + namespace`. */
export const ArtifactUploadV3ResponseSchema = z.strictObject({
  artifactId: IdSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.int().nonnegative(),
});

/** Инструменты MCP V3 (`elsync-mcp --node <key>` и шлюз): ключ узла → имя инструмента. */
export const McpNodeToolsRequestSchema = z.strictObject({
  nodeKey: NodeKeySchema.optional(),
});
