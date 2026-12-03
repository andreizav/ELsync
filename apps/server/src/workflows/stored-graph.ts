import {
  RoutineGraphSchema,
  WorkflowGraphSchema,
  migrateGraphV1toV2,
  migrateGraphV2toV1,
  type ElementKind,
  type RoutineGraph,
  type WorkflowGraph,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';

/** Каталог tenant в обе стороны (V2-ключ строки ↔ V3 `nodeType`). */
export interface CatalogKeyMap {
  /** Вид V2 по ключу строки каталога — для точной миграции v1 → v2. */
  elementKind: (elementKey: string) => ElementKind | undefined;
  /** Ключ строки каталога по V3 `nodeType` (сгенерированный `x.y` виден в V3 как `x.y.action`). */
  elementKeyOf: (nodeType: string) => string;
}

export const IDENTITY_CATALOG_KEYS: CatalogKeyMap = {
  elementKind: () => undefined,
  elementKeyOf: (nodeType) => nodeType,
};

function schemaVersionOf(raw: unknown): unknown {
  return raw && typeof raw === 'object' ? (raw as { schemaVersion?: unknown }).schemaVersion : null;
}

/**
 * Граф из запроса/БД → канонический `WorkflowGraph` v2 (V3-13). Строки и запросы v1
 * (`/routines/*`, старые фикстуры) мигрируются на лету `migrateGraphV1toV2`.
 */
export function toWorkflowGraphV2(
  raw: unknown,
  keys: CatalogKeyMap = IDENTITY_CATALOG_KEYS,
): WorkflowGraph {
  const isV1 = schemaVersionOf(raw) === 1;
  const parsed = isV1 ? RoutineGraphSchema.safeParse(raw) : WorkflowGraphSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ElsyncError(
      'GRAPH_VALIDATION_FAILED',
      isV1
        ? 'Граф не соответствует схеме RoutineGraph (v1)'
        : 'Граф не соответствует схеме WorkflowGraph (v2)',
      {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      { status: 400 },
    );
  }
  return isV1
    ? migrateGraphV1toV2(parsed.data as RoutineGraph, { elementKind: keys.elementKind })
    : (parsed.data as WorkflowGraph);
}

/** Хранимый граф (v2 или legacy v1) → v2; битая строка — `GRAPH_STORED_INVALID`. */
export function readStoredGraph(
  raw: unknown,
  keys: CatalogKeyMap = IDENTITY_CATALOG_KEYS,
): WorkflowGraph {
  try {
    return toWorkflowGraphV2(raw, keys);
  } catch (error) {
    if (error instanceof ElsyncError) {
      throw new ElsyncError(
        'GRAPH_STORED_INVALID',
        'Сохранённый граф версии сценария повреждён',
        error.details,
        { status: 500 },
      );
    }
    throw error;
  }
}

/**
 * V2-представление (`RoutineVersionView.graph`) поверх графа v2 для алиасов `/routines/*`
 * (до V3-28): активации без аналога в V2 (вебхук, чат-команда) опускаются.
 */
export function legacyGraphView(
  graph: WorkflowGraph,
  keys: CatalogKeyMap = IDENTITY_CATALOG_KEYS,
): RoutineGraph {
  return migrateGraphV2toV1(graph, null, keys.elementKeyOf, 'skip');
}
