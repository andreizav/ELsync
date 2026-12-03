import { z } from 'zod';
import { API_PREFIX } from './constants.js';

export { API_PREFIX };

/** Тело доменной ошибки (`ElsyncError`): код — машинный, message — для человека. */
export const ErrorBodySchema = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'код ошибки в UPPER_SNAKE_CASE'),
  message: z.string().min(1),
  details: z.unknown().optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/** Ответ REST с ошибкой: `{ error: { code, message, details? } }` (§8). */
export const ErrorResponseSchema = z.strictObject({ error: ErrorBodySchema });
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

export const HealthStatusSchema = z.enum(['ok', 'degraded', 'down']);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

/** Состояние одного компонента ядра в `GET /health`. */
export const ComponentHealthSchema = z.object({
  status: HealthStatusSchema,
  message: z.string().optional(),
});
export type ComponentHealth = z.infer<typeof ComponentHealthSchema>;

/** Роль процесса сервера в Queue Mode (§2.1, V3-12): `all` совмещает `main` и `worker`. */
export const PROCESS_ROLES = ['all', 'main', 'worker'] as const;
export const ProcessRoleSchema = z.enum(PROCESS_ROLES);
export type ProcessRole = z.infer<typeof ProcessRoleSchema>;

/**
 * Живые исполнители `workflow_runs` по Redis-heartbeat `proc:<role>:<hostname>:<pid>` (V3-12):
 * `alive` — процессы `worker`/`all`, `busy` — сколько запусков исполняется сейчас,
 * `role` — роль процесса, ответившего на health. `degraded` — у `main` нет ни одного воркера.
 */
export const WorkersHealthSchema = ComponentHealthSchema.extend({
  alive: z.int().nonnegative(),
  busy: z.int().nonnegative(),
  role: ProcessRoleSchema,
});
export type WorkersHealth = z.infer<typeof WorkersHealthSchema>;

/** Компоненты добавляются в своих тикетах (db/qdrant — T02, aiWorker — T07, claudeCli — T08b, workers — V3-12). */
export const HealthComponentsSchema = z
  .object({
    db: ComponentHealthSchema,
    redis: ComponentHealthSchema,
    qdrant: ComponentHealthSchema,
    aiWorker: ComponentHealthSchema,
    claudeCli: ComponentHealthSchema,
    workers: WorkersHealthSchema,
  })
  .partial()
  .strict();
export type HealthComponents = z.infer<typeof HealthComponentsSchema>;

/** Ответ `GET /api/v1/health` (§8.2). Единственный эндпоинт без guard. */
export const HealthResponseSchema = z.object({
  status: HealthStatusSchema,
  version: z.string().min(1),
  gitCommit: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .nullable(),
  /** Идёт публикация (merge в `main`) — `deploy.sh` не стартует, пока `true`. */
  publishing: z.boolean(),
  /** Роль процесса, ответившего на health (V3-12). */
  processRole: ProcessRoleSchema.optional(),
  components: HealthComponentsSchema,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
