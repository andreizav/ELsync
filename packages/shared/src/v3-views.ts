/**
 * Переходные представления V2 → V3 для REST V3 (V3-06): сервер и БД ещё хранят формы V2
 * (граф v1, `RunView`, `ElementManifest`), а `/workflows/*`, `/nodes/*` отдают контракты V3.
 * Снимаются вместе с V2-формами в V3-28.
 */
import type { TriggerType } from './common.js';
import type { ElementCatalogItem, ElementManifest } from './element.js';
import { elementExposure } from './element.js';
import { executionOriginFromLegacy, type ExecutionTriggerType } from './execution-data.js';
import {
  MAIN_PORT_DEF,
  NodeCatalogItemSchema,
  NodeManifestSchema,
  nodeKindFromElementKind,
  resolveNodeKey,
  type NodeCatalogItem,
  type NodeManifest,
  type TriggerActivationMode,
} from './node.js';
import type { Routine, RoutineDetail, RoutineVersionView } from './routine.js';
import { WorkflowRunSchema, type RunView, type WorkflowRun } from './run.js';
import {
  WorkflowDetailSchema,
  WorkflowSchema,
  WorkflowVersionSchema,
  migrateGraphV1toV2,
  type MigrateGraphOptions,
  type Workflow,
  type WorkflowDetail,
  type WorkflowVersion,
} from './workflow.js';

export interface WorkflowViewOptions extends MigrateGraphOptions {
  /** `workflows.namespace` (в V2-DTO его нет); по умолчанию `default`. */
  namespace?: string;
}

export function workflowFromRoutine(routine: Routine, namespace = 'default'): Workflow {
  const { enabled, ...rest } = routine;
  return WorkflowSchema.parse({ ...rest, namespace, enabled: enabled ?? true });
}

export function workflowVersionFromRoutine(
  version: RoutineVersionView,
  options: MigrateGraphOptions = {},
): WorkflowVersion {
  const { routineId, graph, ...rest } = version;
  return WorkflowVersionSchema.parse({
    ...rest,
    workflowId: routineId,
    graph: migrateGraphV1toV2(graph, options),
  });
}

export function workflowDetailFromRoutine(
  detail: RoutineDetail,
  options: WorkflowViewOptions = {},
): WorkflowDetail {
  const toVersion = (v: RoutineVersionView | null): WorkflowVersion | null =>
    v ? workflowVersionFromRoutine(v, options) : null;
  return WorkflowDetailSchema.parse({
    workflow: workflowFromRoutine(detail.routine, options.namespace),
    draftVersion: toVersion(detail.draftVersion),
    publishedVersion: toVersion(detail.publishedVersion),
  });
}

const EXECUTION_TRIGGER: Record<TriggerType, ExecutionTriggerType> = {
  MANUAL: 'manual',
  CRON: 'schedule',
  CALENDAR: 'calendar',
  FILE_WATCH: 'file_watch',
  DRIVE_CHANGES: 'drive_changes',
  EVENT: 'event',
};

/** `triggerNodeId` — `trigger_states.node_key` запуска (сервер знает его по `triggerId`). */
export function workflowRunFromRunView(run: RunView, triggerNodeId: string | null): WorkflowRun {
  const { routineId, routineVersionId, triggerId: _triggerId, triggerType, origin, ...rest } = run;
  return WorkflowRunSchema.parse({
    ...rest,
    workflowId: routineId,
    workflowVersionId: routineVersionId,
    triggerType: EXECUTION_TRIGGER[triggerType],
    triggerNodeId,
    origin: executionOriginFromLegacy(origin),
  });
}

const ACTIVATION_MODES: Record<string, TriggerActivationMode[]> = {
  'local.folder.trigger': ['manual', 'watch', 'schedule'],
  'gdrive.folder.trigger': ['manual', 'poll', 'schedule'],
};

/**
 * Манифест V2 → V3: ключ по `NODE_KEY_ALIASES`/суффиксу, вид, порты `main`, `exposure` как
 * opt-in `asApi/asMcp`. Входы TRIGGER и выходы DESTINATION — пустые (инварианты V3).
 */
export function nodeManifestFromElement(manifest: ElementManifest): NodeManifest {
  const kind = nodeKindFromElementKind(manifest.kind);
  const key = resolveNodeKey(manifest.key, manifest.kind);
  const exposure = elementExposure(manifest);
  return NodeManifestSchema.parse({
    key,
    version: manifest.version,
    kind,
    name: manifest.name,
    description: manifest.description,
    inputPorts: kind === 'TRIGGER' ? [] : (manifest.inputPorts ?? [MAIN_PORT_DEF]),
    outputPorts: kind === 'DESTINATION' ? [] : (manifest.outputPorts ?? [MAIN_PORT_DEF]),
    inputKinds: kind === 'TRIGGER' ? [] : manifest.inputKinds,
    outputKinds: kind === 'DESTINATION' ? [] : manifest.outputKinds,
    configSchema: manifest.configSchema,
    ...(manifest.uiSchema !== undefined && { uiSchema: manifest.uiSchema }),
    ...(kind === 'ACTION' &&
      manifest.inputSchema !== undefined && {
        inputSchema: manifest.inputSchema,
      }),
    ...(kind === 'ACTION' &&
      manifest.outputSchema !== undefined && {
        outputSchema: manifest.outputSchema,
      }),
    executionModel: manifest.executionModel,
    exposure: {
      asApi: exposure.api,
      asMcp: exposure.mcp,
      visibility: 'private',
      ...(exposure.mcp &&
        exposure.mcpToolName !== undefined && {
          mcpToolName: exposure.mcpToolName,
        }),
      scopes: exposure.scopes,
    },
    ...(kind === 'TRIGGER' && {
      activationModes:
        manifest.activationModes ??
        ACTIVATION_MODES[key] ??
        (manifest.supportsWatch ? ['manual', 'watch'] : ['manual']),
    }),
    ...(manifest.requiredSecrets !== undefined && { requiredSecrets: manifest.requiredSecrets }),
  });
}

export function nodeCatalogItemFromElement(item: ElementCatalogItem): NodeCatalogItem {
  return NodeCatalogItemSchema.parse({
    manifest: nodeManifestFromElement(item.manifest),
    status: item.status,
    origin: item.origin,
  });
}
