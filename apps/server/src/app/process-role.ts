import { PROCESS_ROLES, type ProcessRole } from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';

/**
 * Роль процесса в Queue Mode (§2.1, V3-12) из `ELSYNC_PROCESS_ROLE`; по умолчанию `all`
 * (`pnpm dev` и тесты). Читается при каждом вызове: тесты переключают роль через `vi.stubEnv`.
 */
export function resolveProcessRole(env: NodeJS.ProcessEnv = process.env): ProcessRole {
  const raw = env['ELSYNC_PROCESS_ROLE']?.trim().toLowerCase();
  if (!raw) return 'all';
  const role = PROCESS_ROLES.find((r) => r === raw);
  if (!role) {
    throw new ElsyncError(
      'INVALID_PROCESS_ROLE',
      `ELSYNC_PROCESS_ROLE должен быть одним из: ${PROCESS_ROLES.join(', ')}`,
      { value: raw },
    );
  }
  return role;
}

/** HTTP/REST, Socket.IO gateway, вебхуки и `agent_worktree` — только `main`/`all`. */
export function isMainRole(role: ProcessRole = resolveProcessRole()): boolean {
  return role !== 'worker';
}

/** Потребители `workflow_runs` (и будущих `chat_realtime`/`ingestion_pipeline`/`rag_compaction`). */
export function isWorkerRole(role: ProcessRole = resolveProcessRole()): boolean {
  return role !== 'main';
}

/** Превью-инстанс (§10.5) — свой однопроцессный режим, ролями Queue Mode не управляется. */
export function isPreviewProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['ELSYNC_MODE']?.trim() === 'preview';
}

/** Префикс ключей BullMQ/Redis процесса (изоляция тестов и превью). */
export function redisKeyPrefix(env: NodeJS.ProcessEnv = process.env): string {
  return env['BULLMQ_PREFIX']?.trim() || 'elsync';
}
