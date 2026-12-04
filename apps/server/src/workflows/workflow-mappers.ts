import { randomBytes } from 'node:crypto';
import {
  RoutineGraphSchema,
  type Routine,
  type RoutineVersionView,
  type WorkflowVersion,
} from '@elsync/shared';
import type {
  Workflow as RoutineRow,
  WorkflowVersion as VersionRow,
} from '../generated/prisma/client.js';
import {
  IDENTITY_CATALOG_KEYS,
  legacyGraphView,
  readStoredGraph,
  type CatalogKeyMap,
} from './stored-graph.js';

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

export function slugifyRoutineName(name: string): string {
  const transliterated = [...name.toLowerCase()].map((ch) => CYRILLIC_MAP[ch] ?? ch).join('');
  const cleaned = transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return cleaned.length > 0 ? cleaned : `routine-${randomBytes(3).toString('hex')}`;
}

export function toRoutineDto(row: RoutineRow): Routine {
  return {
    id: row.id,
    tenantId: row.tenantId,
    folderId: row.folderId,
    slug: row.slug,
    name: row.name,
    ...(row.description !== null && { description: row.description }),
    status: row.status,
    executionMode: row.executionMode,
    concurrency: row.concurrency,
    priority: row.priority,
    enabled: row.enabled,
    ...(row.draftVersionId !== null && { draftVersionId: row.draftVersionId }),
    ...(row.publishedVersionId !== null && { publishedVersionId: row.publishedVersionId }),
    ...(row.worktreeJobId !== null && { worktreeJobId: row.worktreeJobId }),
  };
}

/** V2-представление версии (`/routines/*`, до V3-28) поверх хранимого графа v2 (или legacy v1). */
export function toVersionDto(
  row: VersionRow,
  keys: CatalogKeyMap = IDENTITY_CATALOG_KEYS,
): RoutineVersionView {
  return {
    id: row.id,
    routineId: row.workflowId,
    version: row.version,
    status: row.status,
    graph: RoutineGraphSchema.parse(legacyGraphView(readStoredGraph(row.graph, keys), keys)),
    gitBranch: row.gitBranch,
    gitCommit: row.gitCommit,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Версия V3 (`/workflows/*`): граф v2 как хранится; строка v1 мигрируется на лету. */
export function toWorkflowVersionDto(
  row: VersionRow,
  keys: CatalogKeyMap = IDENTITY_CATALOG_KEYS,
): WorkflowVersion {
  return {
    id: row.id,
    workflowId: row.workflowId,
    version: row.version,
    status: row.status,
    graph: readStoredGraph(row.graph, keys),
    gitBranch: row.gitBranch,
    gitCommit: row.gitCommit,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}
