import type { ConsoleContext } from '@elsync/shared';

/** Что пользователь видит на поверхности — подсказка Read-Only ассистенту (V3-11a). */
const SURFACE_HINTS: Record<ConsoleContext['surface'], string> = {
  overview: 'обзор системы (общий чат по всему проекту)',
  workflows: 'список сценариев',
  workflow: 'холст сценария',
  node: 'узел сценария (настройка/подключение)',
  alerts: 'алерты',
  devices: 'устройства',
  archive: 'архив',
  settings: 'настройки',
  job: 'агентская задача',
};

export interface ConsoleContextPrompt {
  surface: ConsoleContext['surface'];
  scopeType: ConsoleContext['scopeType'];
  hint: string;
  workflowId?: string;
  nodeId?: string;
  section?: string;
  entityId?: string;
}

/**
 * Сводка контекста пульта для промпта: только идентификаторы и подпись поверхности,
 * без пользовательских данных (они подтягиваются из БД отдельно и оборачиваются).
 */
export function consoleContextForPrompt(
  ctx: ConsoleContext | undefined,
): ConsoleContextPrompt | null {
  if (!ctx) return null;
  return {
    surface: ctx.surface,
    scopeType: ctx.scopeType,
    hint: SURFACE_HINTS[ctx.surface],
    ...(ctx.workflowId !== undefined && { workflowId: ctx.workflowId }),
    ...(ctx.nodeId !== undefined && { nodeId: ctx.nodeId }),
    ...(ctx.section !== undefined && { section: ctx.section }),
    ...(ctx.entityId !== undefined && { entityId: ctx.entityId }),
  };
}

/** Сценарий фокуса: привязка треда важнее, иначе — сценарий текущего экрана. */
export function focusedWorkflowId(
  threadWorkflowId: string | undefined,
  ctx: ConsoleContext | undefined,
): string | undefined {
  return threadWorkflowId ?? (ctx?.scopeType === 'PROJECT' ? undefined : ctx?.workflowId);
}
