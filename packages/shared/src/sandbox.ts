import { z } from 'zod';

/**
 * Контракты песочницы QuickJS / WASM (V3-16, spec §6):
 * жёсткие лимиты памяти, времени и размера батча без доступа к host-окружению.
 */

export const SANDBOX_DEFAULT_TIMEOUT_MS = 15_000;
export const SANDBOX_MAX_TIMEOUT_MS = 30_000;
export const SANDBOX_DEFAULT_MEMORY_MB = 64;
export const SANDBOX_MAX_MEMORY_MB = 128;
export const SANDBOX_MAX_ITEM_JSON_BYTES = 256 * 1024;
export const SANDBOX_MAX_BATCH_BYTES = 5 * 1024 * 1024;
export const SANDBOX_MAX_LOG_LINES = 200;

export const SandboxErrorCodeSchema = z.enum([
  'SANDBOX_TIMEOUT',
  'SANDBOX_OOM',
  'SANDBOX_RUNTIME_ERROR',
  'SANDBOX_INVALID_OUTPUT',
  'SANDBOX_PAYLOAD_TOO_LARGE',
]);
export type SandboxErrorCode = z.infer<typeof SandboxErrorCodeSchema>;

export const CodeQuickJsConfigSchema = z.strictObject({
  code: z.string().min(1).max(65_536).default('return items.map((item) => ({ json: item.json }));'),
  timeoutMs: z.int().min(50).max(SANDBOX_MAX_TIMEOUT_MS).default(SANDBOX_DEFAULT_TIMEOUT_MS),
  memoryMb: z.int().min(8).max(SANDBOX_MAX_MEMORY_MB).default(SANDBOX_DEFAULT_MEMORY_MB),
});
export type CodeQuickJsConfig = z.infer<typeof CodeQuickJsConfigSchema>;

export const SandboxEvalItemSchema = z.strictObject({
  json: z.record(z.string(), z.unknown()),
});
export type SandboxEvalItem = z.infer<typeof SandboxEvalItemSchema>;

export const SandboxEvalRequestSchema = z.strictObject({
  code: z.string().min(1).max(65_536),
  items: z
    .array(SandboxEvalItemSchema)
    .max(1000)
    .default([{ json: {} }]),
  timeoutMs: z.int().min(50).max(SANDBOX_MAX_TIMEOUT_MS).optional(),
  memoryMb: z.int().min(8).max(SANDBOX_MAX_MEMORY_MB).optional(),
});
export type SandboxEvalRequest = z.infer<typeof SandboxEvalRequestSchema>;

export const SandboxEvalErrorSchema = z.strictObject({
  code: SandboxErrorCodeSchema,
  message: z.string().min(1),
  line: z.int().positive().optional(),
});
export type SandboxEvalError = z.infer<typeof SandboxEvalErrorSchema>;

export const SandboxEvalResponseSchema = z.strictObject({
  ok: z.boolean(),
  items: z.array(SandboxEvalItemSchema).optional(),
  ports: z.array(z.array(SandboxEvalItemSchema)).optional(),
  error: SandboxEvalErrorSchema.optional(),
  logs: z.array(z.string()),
  durationMs: z.int().nonnegative(),
});
export type SandboxEvalResponse = z.infer<typeof SandboxEvalResponseSchema>;
