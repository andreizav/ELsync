import { z } from 'zod';
import { UserInputKindSchema } from './agent.js';
import {
  ElementKeySchema,
  IdSchema,
  IsoDateTimeSchema,
  JsonSchemaSchema,
  TenantIdSchema,
} from './common.js';
import { ExperienceKindSchema } from './memory.js';
import { RoutineGraphSchema } from './routine.js';
import { SettingDefinitionSchema, SettingKeySchema } from './settings.js';

/** Тип токена MCP (≡ Prisma `McpTokenKind`, §10.3). */
export const McpTokenKindSchema = z.enum(['JOB', 'ELEMENT']);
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

export const DelegateAgentKindSchema = z.enum(['gemini_cli', 'ollama']);
export type DelegateAgentKind = z.infer<typeof DelegateAgentKindSchema>;

export const DelegateInputSchema = z.strictObject({
  agent: DelegateAgentKindSchema,
  task: z.string().trim().min(1).max(20_000),
  files: z.array(z.string().min(1).max(500)).max(50).optional(),
});
export type DelegateInput = z.infer<typeof DelegateInputSchema>;
