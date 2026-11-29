import { z } from 'zod';

/** Базовый префикс REST API (§8). */
export const API_PREFIX = 'api/v1';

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

/** Компоненты добавляются в своих тикетах (db/qdrant — T02, aiWorker — T07, claudeCli — T08b). */
export const HealthComponentsSchema = z
  .object({
    db: ComponentHealthSchema,
    redis: ComponentHealthSchema,
    qdrant: ComponentHealthSchema,
    aiWorker: ComponentHealthSchema,
    claudeCli: ComponentHealthSchema,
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
  components: HealthComponentsSchema,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
