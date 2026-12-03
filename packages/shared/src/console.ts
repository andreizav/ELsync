import { z } from 'zod';
import { IdSchema } from './common.js';
import { CONSOLE_SETTINGS_SECTIONS } from './console-core.js';
import { INodeExecutionDataSchema } from './execution-data.js';

/**
 * Пульт-«телефон» (V3-11a, spec §16.6): единый Chat-First пульт справа от системы.
 *
 * Три сериализуемых контракта — общие для веб-панели и будущих устройств-пультов
 * (личный телефон, планшет): хост лишь рендерит их, логика контекста и экранов одна.
 * - `ConsoleContext` — где сейчас пользователь (навигация → контекст чата, Read-Only);
 * - `ConsoleScreen` — вкладка внутри «телефона» (чат, подключение узла, настройки, данные);
 * - `ConsoleRemoteCommand` — команда хосту пульта (открыть экран / сменить контекст) по
 *   комнате `device:<id>`; веб-панель — хост `web_panel`, устройство — `device`.
 */

/**
 * Контекст треда V3. Временное имя: `ChatScopeType` пока V2-форма (`ROUTINE`/`ELEMENT`) —
 * её пишет сервер и enum БД (переименование значений — миграция 🔒 V3-05).
 */
export const ChatScopeTypeV3Schema = z.enum(['PROJECT', 'WORKFLOW', 'NODE']);
export type ChatScopeTypeV3 = z.infer<typeof ChatScopeTypeV3Schema>;

/** Поверхность системы, на которой находится пользователь (из маршрута). */
export const ConsoleSurfaceSchema = z.enum([
  'overview',
  'workflows',
  'workflow',
  'node',
  'alerts',
  'devices',
  'archive',
  'settings',
  'job',
]);
export type ConsoleSurface = z.infer<typeof ConsoleSurfaceSchema>;

const ShortRefSchema = z.string().trim().min(1).max(128);

/**
 * Контекст пульта. `scopeType` — Read-Only область разговора (`PROJECT | WORKFLOW | NODE`),
 * `surface`/`section`/`entityId` — подсказка ассистенту, что пользователь видит на экране.
 */
export const ConsoleContextSchema = z
  .strictObject({
    surface: ConsoleSurfaceSchema,
    scopeType: ChatScopeTypeV3Schema,
    workflowId: IdSchema.optional(),
    nodeId: ShortRefSchema.optional(),
    /** Подраздел экрана: вкладка настроек, фильтр алертов и т.п. */
    section: z.string().trim().min(1).max(64).optional(),
    /** Сущность экрана: `alertId`, `deviceId`, `jobId`. */
    entityId: ShortRefSchema.optional(),
    /** Устройство-хост пульта (удалённый пульт с телефона), если не веб-панель. */
    deviceId: IdSchema.optional(),
  })
  .superRefine((ctx, issue) => {
    if (ctx.scopeType !== 'PROJECT' && !ctx.workflowId) {
      issue.addIssue({ code: 'custom', path: ['workflowId'], message: 'workflowId обязателен' });
    }
    if (ctx.scopeType === 'NODE' && !ctx.nodeId) {
      issue.addIssue({ code: 'custom', path: ['nodeId'], message: 'nodeId обязателен' });
    }
  });
export type ConsoleContext = z.infer<typeof ConsoleContextSchema>;

/** Разделы настроек, которые пульт умеет показать экраном (вкладки страницы настроек). */
export const ConsoleSettingsSectionSchema = z.enum(CONSOLE_SETTINGS_SECTIONS);
export type ConsoleSettingsSection = z.infer<typeof ConsoleSettingsSectionSchema>;

/** Данные для экрана просмотра: снапшот шага запуска или inline-батч (MCP/Action-ответ). */
export const ConsoleDataSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('run_snapshot'),
    workflowRunId: IdSchema,
    snapshotId: IdSchema,
  }),
  z.strictObject({
    type: z.literal('items'),
    /** Inline JSON ≤ 256 КБ на item (контракт `INodeExecutionData`), без `file://` извне. */
    items: z.array(INodeExecutionDataSchema).max(200),
  }),
]);
export type ConsoleDataSource = z.infer<typeof ConsoleDataSourceSchema>;

/** Экран (вкладка) внутри «телефона». */
export const ConsoleScreenSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('chat') }),
  z.strictObject({
    kind: z.literal('node'),
    workflowId: IdSchema,
    nodeId: ShortRefSchema,
    nodeKey: ShortRefSchema,
    title: z.string().trim().min(1).max(120).optional(),
  }),
  z.strictObject({ kind: z.literal('settings'), section: ConsoleSettingsSectionSchema }),
  z.strictObject({
    kind: z.literal('data'),
    title: z.string().trim().min(1).max(120),
    source: ConsoleDataSourceSchema,
  }),
]);
export type ConsoleScreen = z.infer<typeof ConsoleScreenSchema>;
export type ConsoleScreenKind = ConsoleScreen['kind'];

/** Хост пульта: веб-панель справа или устройство (личный телефон как пульт/точка запуска). */
export const ConsoleHostKindSchema = z.enum(['web_panel', 'device']);
export type ConsoleHostKind = z.infer<typeof ConsoleHostKindSchema>;

/**
 * Команда хосту пульта. Веб-панель исполняет её локально; устройство получит её событием
 * `console.command` в комнате `device:<id>` (транспорт — тикет удалённого пульта).
 */
export const ConsoleRemoteCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open_screen'), screen: ConsoleScreenSchema }),
  z.strictObject({ type: z.literal('set_context'), context: ConsoleContextSchema }),
]);
export type ConsoleRemoteCommand = z.infer<typeof ConsoleRemoteCommandSchema>;
