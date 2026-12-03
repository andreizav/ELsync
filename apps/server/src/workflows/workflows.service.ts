import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  RoutineExportSchema,
  RoutineGraphSchema,
  type CreateRoutineRequest,
  type Routine,
  type RoutineDetail,
  type RoutineExport,
  type CloneRoutineRequest,
  type RoutineImportRequest,
  type RoutineImportResponse,
  type RoutineVersionView,
  type UpdateRoutineRequest,
  type WorkflowGraph,
  type WorkflowVersion,
  canonicalNodeKey,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { NodeStateService } from '../nodes/node-state.service.js';
import {
  Prisma,
  type Workflow as RoutineRow,
  type WorkflowVersion as VersionRow,
} from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  computeCursorFingerprint,
  GraphValidatorService,
  triggerStateOf,
} from './graph-validator.service.js';
import {
  IDENTITY_CATALOG_KEYS,
  legacyGraphView,
  readStoredGraph,
  toWorkflowGraphV2,
  type CatalogKeyMap,
} from './stored-graph.js';

/** V3-13: `workflow_versions.graph` хранит канонический `WorkflowGraph` v2. */
const EMPTY_GRAPH: WorkflowGraph = { schemaVersion: 2, nodes: [], edges: [] };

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

@Injectable()
export class WorkflowsService {
  private readonly lifecycleListeners = new Set<
    (tenantId: string, routineId: string) => Promise<void>
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly validator: GraphValidatorService,
    private readonly elementState: NodeStateService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  onRoutineLifecycleChanged(
    listener: (tenantId: string, routineId: string) => Promise<void>,
  ): void {
    this.lifecycleListeners.add(listener);
  }

  private async notifyLifecycleChanged(tenantId: string, routineId: string): Promise<void> {
    for (const listener of this.lifecycleListeners) {
      await listener(tenantId, routineId);
    }
  }

  async getDetail(tenantId: string, id: string): Promise<RoutineDetail> {
    const routine = await this.prisma.workflow.findFirst({ where: { id, tenantId } });
    if (!routine) {
      throw new ElsyncError('ROUTINE_NOT_FOUND', 'Рутина не найдена', { id }, { status: 404 });
    }
    const [draft, published] = await Promise.all([
      routine.draftVersionId
        ? this.prisma.workflowVersion.findFirst({ where: { id: routine.draftVersionId, tenantId } })
        : Promise.resolve(null),
      routine.publishedVersionId
        ? this.prisma.workflowVersion.findFirst({
            where: { id: routine.publishedVersionId, tenantId },
          })
        : Promise.resolve(null),
    ]);
    const keys = await this.validator.catalogKeys(tenantId);
    return {
      routine: toRoutineDto(routine),
      draftVersion: draft ? toVersionDto(draft, keys) : null,
      publishedVersion: published ? toVersionDto(published, keys) : null,
    };
  }

  /** V3 (`/workflows/*`): версии сценария с графом v2 как он хранится (без V2-представления). */
  async getVersionRowsV3(
    tenantId: string,
    routineId: string,
  ): Promise<{
    routine: RoutineRow;
    draft: WorkflowVersion | null;
    published: WorkflowVersion | null;
  }> {
    const routine = await this.prisma.workflow.findFirst({ where: { id: routineId, tenantId } });
    if (!routine) {
      throw new ElsyncError(
        'ROUTINE_NOT_FOUND',
        'Рутина не найдена',
        { id: routineId },
        { status: 404 },
      );
    }
    const keys = await this.validator.catalogKeys(tenantId);
    const load = async (id: string | null): Promise<WorkflowVersion | null> => {
      if (!id) return null;
      const row = await this.prisma.workflowVersion.findFirst({ where: { id, tenantId } });
      return row ? toWorkflowVersionDto(row, keys) : null;
    };
    const [draft, published] = await Promise.all([
      load(routine.draftVersionId),
      load(routine.publishedVersionId),
    ]);
    return { routine, draft, published };
  }

  async listVersionsV3(tenantId: string, routineId: string): Promise<WorkflowVersion[]> {
    await this.listVersions(tenantId, routineId);
    const keys = await this.validator.catalogKeys(tenantId);
    const rows = await this.prisma.workflowVersion.findMany({
      where: { workflowId: routineId, tenantId },
      orderBy: { version: 'desc' },
    });
    return rows.map((row) => toWorkflowVersionDto(row, keys));
  }

  async getVersionV3(
    tenantId: string,
    routineId: string,
    versionNumber: number,
  ): Promise<WorkflowVersion> {
    await this.getVersion(tenantId, routineId, versionNumber);
    const row = await this.prisma.workflowVersion.findFirstOrThrow({
      where: { workflowId: routineId, tenantId, version: versionNumber },
    });
    return toWorkflowVersionDto(row, await this.validator.catalogKeys(tenantId));
  }

  async create(
    tenantId: string,
    body: CreateRoutineRequest,
    actor: AuditActor,
  ): Promise<RoutineDetail> {
    const detail = await this.prisma.$transaction(async (tx) => {
      const folder = await tx.folder.findFirst({ where: { id: body.folderId, tenantId } });
      if (!folder) {
        throw new ElsyncError(
          'FOLDER_NOT_FOUND',
          'Папка не найдена',
          { folderId: body.folderId },
          { status: 404 },
        );
      }
      const slug = await this.allocateUniqueSlug(
        tx,
        tenantId,
        body.slug ?? slugifyRoutineName(body.name),
      );
      const routine = await tx.workflow.create({
        data: {
          tenantId,
          folderId: body.folderId,
          slug,
          name: body.name,
          description: body.description ?? null,
          status: 'DRAFT',
          executionMode: body.executionMode,
          concurrency: body.concurrency,
          priority: body.priority,
        },
      });
      const version = await tx.workflowVersion.create({
        data: {
          tenantId,
          workflowId: routine.id,
          version: 1,
          status: 'DRAFT',
          graph: EMPTY_GRAPH as unknown as Prisma.InputJsonValue,
          createdBy: actor.userId ?? 'system',
        },
      });
      const updated = await tx.workflow.update({
        where: { id: routine.id },
        data: { draftVersionId: version.id },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'routine.create',
          target: `routine:${routine.id}`,
          details: { slug, name: routine.name, folderId: routine.folderId },
        },
        tx,
      );
      return {
        routine: toRoutineDto(updated),
        draftVersion: toVersionDto(version),
        publishedVersion: null,
      };
    });

    this.realtime.publish(tenantId, 'tree.changed', {
      folderId: detail.routine.folderId,
      workflowId: detail.routine.id,
    });
    return detail;
  }

  async update(
    tenantId: string,
    id: string,
    body: UpdateRoutineRequest,
    actor: AuditActor,
  ): Promise<Routine> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const current = await tx.workflow.findFirst({ where: { id, tenantId } });
      if (!current) {
        throw new ElsyncError('ROUTINE_NOT_FOUND', 'Рутина не найдена', { id }, { status: 404 });
      }
      if (body.folderId !== undefined) {
        const folder = await tx.folder.findFirst({ where: { id: body.folderId, tenantId } });
        if (!folder) {
          throw new ElsyncError(
            'FOLDER_NOT_FOUND',
            'Папка не найдена',
            { folderId: body.folderId },
            { status: 404 },
          );
        }
      }
      const next = await tx.workflow.update({
        where: { id },
        data: {
          ...(body.folderId !== undefined && { folderId: body.folderId }),
          ...(body.name !== undefined && { name: body.name }),
          ...(body.description !== undefined && { description: body.description }),
          ...(body.executionMode !== undefined && { executionMode: body.executionMode }),
          ...(body.concurrency !== undefined && { concurrency: body.concurrency }),
          ...(body.priority !== undefined && { priority: body.priority }),
          ...(body.enabled !== undefined && { enabled: body.enabled }),
        },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'routine.update',
          target: `routine:${id}`,
          details: { fields: Object.keys(body) },
        },
        tx,
      );
      return next;
    });

    this.realtime.publish(
      tenantId,
      'workflow.updated',
      {
        workflowId: updated.id,
        status: updated.status,
        enabled: updated.enabled,
      },
      { workflowId: updated.id },
    );
    this.realtime.publish(tenantId, 'tree.changed', {
      folderId: updated.folderId,
      workflowId: updated.id,
    });
    await this.notifyLifecycleChanged(tenantId, updated.id);
    return toRoutineDto(updated);
  }

  async saveDraftGraph(
    tenantId: string,
    routineId: string,
    rawGraph: unknown,
    actor: AuditActor,
    options: { status?: 'DRAFT' | 'DEMO'; gitBranch?: string | null } = {},
  ): Promise<RoutineVersionView> {
    const targetStatus = options.status ?? 'DRAFT';
    const validated = await this.validator.validate(tenantId, rawGraph, {
      mode: targetStatus === 'DRAFT' ? 'draft' : 'strict',
    });

    const { versionRow, routineRow } = await this.prisma.$transaction(async (tx) => {
      const routine = await tx.workflow.findFirst({ where: { id: routineId, tenantId } });
      if (!routine) {
        throw new ElsyncError(
          'ROUTINE_NOT_FOUND',
          'Рутина не найдена',
          { id: routineId },
          { status: 404 },
        );
      }

      const canonicalGraph: WorkflowGraph = {
        ...validated.graph,
        nodes: validated.graph.nodes.map((node) => ({
          ...node,
          config: validated.nodesByKey.get(node.id)?.config ?? node.config,
        })),
      };

      const existingDraft = routine.draftVersionId
        ? await tx.workflowVersion.findFirst({ where: { id: routine.draftVersionId, tenantId } })
        : null;
      const draftHasRuns = existingDraft
        ? (await tx.workflowRun.count({ where: { workflowVersionId: existingDraft.id } })) > 0
        : false;

      let version: VersionRow;
      // V3-15: если черновик перезаписывается на месте до публикации, сохраняем выданный secretHash
      const preservedSecrets = new Map<string, string>();
      if (existingDraft && existingDraft.status === targetStatus && !draftHasRuns) {
        const existingWebhookTriggers = await tx.triggerState.findMany({
          where: { workflowVersionId: existingDraft.id, secretHash: { not: null } },
          select: { nodeKey: true, secretHash: true },
        });
        for (const t of existingWebhookTriggers) {
          if (t.secretHash) preservedSecrets.set(t.nodeKey, t.secretHash);
        }
        await tx.edge.deleteMany({ where: { workflowVersionId: existingDraft.id } });
        await tx.triggerState.deleteMany({ where: { workflowVersionId: existingDraft.id } });
        await tx.nodeInstance.deleteMany({ where: { workflowVersionId: existingDraft.id } });
        version = await tx.workflowVersion.update({
          where: { id: existingDraft.id },
          data: {
            graph: canonicalGraph as unknown as Prisma.InputJsonValue,
            ...(options.gitBranch !== undefined && { gitBranch: options.gitBranch }),
          },
        });
      } else {
        const latest = await tx.workflowVersion.findFirst({
          where: { workflowId: routineId, tenantId },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        version = await tx.workflowVersion.create({
          data: {
            tenantId,
            workflowId: routineId,
            version: (latest?.version ?? 0) + 1,
            status: targetStatus,
            graph: canonicalGraph as unknown as Prisma.InputJsonValue,
            gitBranch: options.gitBranch ?? null,
            createdBy: actor.userId ?? 'system',
          },
        });
      }

      await this.materializeVersionRows(
        tx,
        tenantId,
        routineId,
        version.id,
        canonicalGraph,
        validated.nodesByKey,
        preservedSecrets,
      );

      const nextRoutineStatus = routine.publishedVersionId ? routine.status : targetStatus;
      const updatedRoutine = await tx.workflow.update({
        where: { id: routineId },
        data: {
          draftVersionId: version.id,
          status: nextRoutineStatus,
        },
      });

      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'routine.graph.save',
          target: `routine:${routineId}:v${version.version}`,
          details: { versionId: version.id, nodes: canonicalGraph.nodes.length },
        },
        tx,
      );
      return { versionRow: version, routineRow: updatedRoutine };
    });

    const keys = await this.validator.catalogKeys(tenantId);
    const view = toVersionDto(versionRow, keys);
    this.realtime.publish(
      tenantId,
      'workflow.graph.updated',
      {
        workflowId: routineId,
        versionId: view.id,
        graph: readStoredGraph(versionRow.graph, keys),
      },
      { workflowId: routineId },
    );
    this.realtime.publish(
      tenantId,
      'workflow.updated',
      {
        workflowId: routineId,
        status: routineRow.status,
        enabled: routineRow.enabled,
      },
      { workflowId: routineId },
    );
    return view;
  }

  /**
   * Публикация версии рутины (§6.1 #3–4):
   * - перенос `Trigger.cursor` при совпадении `triggerKey`, `type`, `sourceNodeKey` и `cursorFingerprint`;
   * - отключение триггеров прошлой опубликованной версии в той же транзакции;
   * - сохранение `ElementState(routineId, nodeKey, 'main')`, кроме смены элемента/мажорной версии.
   */
  async publishVersion(
    tenantId: string,
    routineId: string,
    versionId: string,
    actor: AuditActor,
    options: { gitCommit?: string; previewJobId?: string } = {},
  ): Promise<RoutineVersionView> {
    const { publishedVersion, routineRow } = await this.prisma.$transaction(async (tx) => {
      const routine = await tx.workflow.findFirst({ where: { id: routineId, tenantId } });
      if (!routine) {
        throw new ElsyncError(
          'ROUTINE_NOT_FOUND',
          'Рутина не найдена',
          { id: routineId },
          { status: 404 },
        );
      }
      const target = await tx.workflowVersion.findFirst({
        where: { id: versionId, workflowId: routineId, tenantId },
      });
      if (!target) {
        throw new ElsyncError(
          'ROUTINE_VERSION_NOT_FOUND',
          'Версия рутины не найдена',
          { versionId },
          { status: 404 },
        );
      }
      await this.validator.validate(tenantId, target.graph, { mode: 'strict' });

      const [nextNodes, nextTriggers] = await Promise.all([
        tx.nodeInstance.findMany({
          where: { workflowVersionId: versionId, tenantId },
          include: { nodeDefinition: true },
        }),
        tx.triggerState.findMany({ where: { workflowVersionId: versionId, tenantId } }),
      ]);

      if (routine.publishedVersionId && routine.publishedVersionId !== versionId) {
        const [prevNodes, prevTriggers] = await Promise.all([
          tx.nodeInstance.findMany({
            where: { workflowVersionId: routine.publishedVersionId, tenantId },
            include: { nodeDefinition: true },
          }),
          tx.triggerState.findMany({
            where: { workflowVersionId: routine.publishedVersionId, tenantId },
          }),
        ]);

        const prevNodeByKey = new Map(prevNodes.map((n) => [n.nodeKey, n]));
        for (const nextNode of nextNodes) {
          const prev = prevNodeByKey.get(nextNode.nodeKey);
          if (!prev) continue;
          const prevMajor = majorSemver(prev.nodeDefinition.version);
          const nextMajor = majorSemver(nextNode.nodeDefinition.version);
          if (prev.nodeDefinition.key !== nextNode.nodeDefinition.key || prevMajor !== nextMajor) {
            await this.elementState.resetMainForNode(
              tenantId,
              routineId,
              nextNode.nodeKey,
              'element_changed_on_publish',
              tx,
            );
          }
        }

        const prevTriggerByKey = new Map(prevTriggers.map((t) => [t.triggerKey, t]));
        for (const nextTrigger of nextTriggers) {
          const prev = prevTriggerByKey.get(nextTrigger.triggerKey);
          const sameSource =
            prev &&
            prev.type === nextTrigger.type &&
            prev.sourceNodeKey === nextTrigger.sourceNodeKey &&
            prev.cursorFingerprint !== null &&
            prev.cursorFingerprint === nextTrigger.cursorFingerprint;
          await tx.triggerState.update({
            where: { id: nextTrigger.id },
            data: {
              cursor:
                sameSource && prev.cursor !== null
                  ? (prev.cursor as Prisma.InputJsonValue)
                  : Prisma.DbNull,
            },
          });
        }

        await tx.triggerState.updateMany({
          where: { workflowVersionId: routine.publishedVersionId, tenantId },
          data: { enabled: false },
        });
      }

      if (options.previewJobId) {
        await tx.nodeState.deleteMany({
          where: { tenantId, workflowId: routineId, scope: `preview:${options.previewJobId}` },
        });
      }

      const published = await tx.workflowVersion.update({
        where: { id: versionId },
        data: {
          status: 'PUBLISHED',
          ...(options.gitCommit !== undefined && { gitCommit: options.gitCommit }),
        },
      });
      await tx.nodeInstance.updateMany({
        where: { workflowVersionId: versionId, tenantId },
        data: { status: 'PUBLISHED' },
      });

      const updatedRoutine = await tx.workflow.update({
        where: { id: routineId },
        data: {
          status: 'PUBLISHED',
          publishedVersionId: versionId,
        },
      });

      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'routine.publish',
          target: `routine:${routineId}:v${published.version}`,
          details: { versionId },
        },
        tx,
      );
      return { publishedVersion: published, routineRow: updatedRoutine };
    });

    this.realtime.publish(
      tenantId,
      'workflow.updated',
      {
        workflowId: routineId,
        status: routineRow.status,
        enabled: routineRow.enabled,
      },
      { workflowId: routineId },
    );
    this.realtime.publish(tenantId, 'tree.changed', {
      folderId: routineRow.folderId,
      workflowId: routineId,
    });
    await this.notifyLifecycleChanged(tenantId, routineId);
    return toVersionDto(publishedVersion, await this.validator.catalogKeys(tenantId));
  }

  async listVersions(tenantId: string, routineId: string): Promise<RoutineVersionView[]> {
    const routine = await this.prisma.workflow.findFirst({ where: { id: routineId, tenantId } });
    if (!routine) {
      throw new ElsyncError(
        'ROUTINE_NOT_FOUND',
        'Рутина не найдена',
        { id: routineId },
        { status: 404 },
      );
    }
    const rows = await this.prisma.workflowVersion.findMany({
      where: { workflowId: routineId, tenantId },
      orderBy: { version: 'desc' },
    });
    const keys = await this.validator.catalogKeys(tenantId);
    return rows.map((row) => toVersionDto(row, keys));
  }

  async getVersion(
    tenantId: string,
    routineId: string,
    versionNumber: number,
  ): Promise<RoutineVersionView> {
    const row = await this.prisma.workflowVersion.findFirst({
      where: { workflowId: routineId, tenantId, version: versionNumber },
    });
    if (!row) {
      throw new ElsyncError(
        'ROUTINE_VERSION_NOT_FOUND',
        `Версия ${versionNumber} рутины не найдена`,
        { routineId, version: versionNumber },
        { status: 404 },
      );
    }
    return toVersionDto(row, await this.validator.catalogKeys(tenantId));
  }

  async exportRoutine(tenantId: string, routineId: string): Promise<RoutineExport> {
    const detail = await this.getDetail(tenantId, routineId);
    const version = detail.draftVersion ?? detail.publishedVersion;
    if (!version) {
      throw new ElsyncError(
        'ROUTINE_VERSION_NOT_FOUND',
        'У рутины нет версий',
        { routineId },
        { status: 404 },
      );
    }
    const uniqueElements = new Map<string, { key: string; version: string }>();
    for (const node of version.graph.nodes) {
      uniqueElements.set(`${node.elementKey}@${node.elementVersion}`, {
        key: node.elementKey,
        version: node.elementVersion,
      });
    }
    return RoutineExportSchema.parse({
      format: 'elsync.routine',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      routine: {
        name: detail.routine.name,
        slug: detail.routine.slug,
        ...(detail.routine.description !== undefined && {
          description: detail.routine.description,
        }),
        executionMode: detail.routine.executionMode,
        concurrency: detail.routine.concurrency,
        priority: detail.routine.priority,
      },
      graph: version.graph,
      elements: [...uniqueElements.values()],
    });
  }

  /**
   * Клон (U03): та же изоляция, что у импорта — новые `NodeInstance`/`Edge`/`Trigger` новой
   * рутины в `DRAFT`; конфиги узлов копируются как есть (секреты в них — только `secret://<id>`).
   */
  async clone(
    tenantId: string,
    routineId: string,
    body: CloneRoutineRequest,
    actor: AuditActor,
  ): Promise<RoutineImportResponse> {
    const source = await this.prisma.workflow.findFirst({ where: { id: routineId, tenantId } });
    if (!source) {
      throw new ElsyncError(
        'ROUTINE_NOT_FOUND',
        'Рутина не найдена',
        { id: routineId },
        { status: 404 },
      );
    }
    const bundle = await this.exportRoutine(tenantId, routineId);
    // Граф v2 как хранится (V3-13): V2-представление экспорта теряет вебхуки и чат-команды.
    const { draft, published } = await this.getVersionRowsV3(tenantId, routineId);
    const graph = (draft ?? published)?.graph ?? bundle.graph;
    return this.importRoutine(
      tenantId,
      {
        folderId: body.folderId ?? source.folderId,
        bundle: { routine: bundle.routine, graph },
        name: body.name ?? `${source.name} (копия)`.slice(0, 200),
      },
      actor,
      { action: 'routine.clone', sourceRoutineId: routineId },
    );
  }

  async importRoutine(
    tenantId: string,
    body: Omit<RoutineImportRequest, 'bundle'> & {
      /** `graph` — v1 (`elsync.routine`) или v2 (`elsync.workflow`, V3-13). */
      bundle: Pick<RoutineImportRequest['bundle'], 'routine'> & { graph: unknown };
    },
    actor: AuditActor,
    auditAs: { action: 'routine.import' | 'routine.clone'; sourceRoutineId?: string } = {
      action: 'routine.import',
    },
  ): Promise<RoutineImportResponse> {
    const keys = await this.validator.catalogKeys(tenantId);
    const parsedGraph = toWorkflowGraphV2(body.bundle.graph, keys);
    const missingElements: Array<{ key: string; version: string }> = [];
    const seen = new Set<string>();

    for (const node of parsedGraph.nodes) {
      const id = `${node.nodeType}@${node.nodeVersion}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const exists = await this.prisma.nodeDefinition.findUnique({
        where: {
          tenantId_key_version: {
            tenantId,
            key: canonicalNodeKey(keys.elementKeyOf(node.nodeType)),
            version: node.nodeVersion,
          },
        },
        select: { id: true },
      });
      if (!exists) {
        missingElements.push({ key: keys.elementKeyOf(node.nodeType), version: node.nodeVersion });
      }
    }

    const validated =
      missingElements.length === 0 ? await this.validator.validate(tenantId, parsedGraph) : null;
    const graphV2 = validated?.graph ?? parsedGraph;

    const result = await this.prisma.$transaction(async (tx) => {
      const folder = await tx.folder.findFirst({ where: { id: body.folderId, tenantId } });
      if (!folder) {
        throw new ElsyncError(
          'FOLDER_NOT_FOUND',
          'Папка не найдена',
          { folderId: body.folderId },
          { status: 404 },
        );
      }
      const baseSlug = body.slug ?? body.bundle.routine.slug;
      const slug = await this.allocateUniqueSlug(tx, tenantId, baseSlug);
      const name = body.name ?? body.bundle.routine.name;

      const routine = await tx.workflow.create({
        data: {
          tenantId,
          folderId: body.folderId,
          slug,
          name,
          description: body.bundle.routine.description ?? null,
          status: 'DRAFT',
          executionMode: body.bundle.routine.executionMode,
          concurrency: body.bundle.routine.concurrency,
          priority: body.bundle.routine.priority,
        },
      });
      const draftGraph: WorkflowGraph = {
        ...graphV2,
        nodes: graphV2.nodes.map((n) => ({
          ...n,
          status: 'DRAFT',
          approved: false,
          ...(validated && { config: validated.nodesByKey.get(n.id)?.config ?? n.config }),
        })),
      };
      const version = await tx.workflowVersion.create({
        data: {
          tenantId,
          workflowId: routine.id,
          version: 1,
          status: 'DRAFT',
          graph: draftGraph as unknown as Prisma.InputJsonValue,
          createdBy: actor.userId ?? 'system',
        },
      });
      if (validated) {
        await this.materializeVersionRows(
          tx,
          tenantId,
          routine.id,
          version.id,
          draftGraph,
          validated.nodesByKey,
        );
      }
      const updated = await tx.workflow.update({
        where: { id: routine.id },
        data: { draftVersionId: version.id },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: auditAs.action,
          target: `routine:${routine.id}`,
          details: {
            slug,
            missingElements,
            ...(auditAs.sourceRoutineId && { sourceRoutineId: auditAs.sourceRoutineId }),
          },
        },
        tx,
      );
      return {
        routine: toRoutineDto(updated),
        draftVersion: toVersionDto(version, keys),
        missingElements,
      };
    });

    this.realtime.publish(tenantId, 'tree.changed', {
      folderId: result.routine.folderId,
      workflowId: result.routine.id,
    });
    return result;
  }

  async archive(tenantId: string, routineId: string, actor: AuditActor): Promise<Routine> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const routine = await tx.workflow.findFirst({ where: { id: routineId, tenantId } });
      if (!routine) {
        throw new ElsyncError(
          'ROUTINE_NOT_FOUND',
          'Рутина не найдена',
          { id: routineId },
          { status: 404 },
        );
      }
      await tx.triggerState.updateMany({
        where: { workflowId: routineId, tenantId },
        data: { enabled: false },
      });
      const archived = await tx.workflow.update({
        where: { id: routineId },
        data: { status: 'ARCHIVED' },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'routine.archive',
          target: `routine:${routineId}`,
          details: {},
        },
        tx,
      );
      return archived;
    });

    this.realtime.publish(
      tenantId,
      'workflow.updated',
      {
        workflowId: updated.id,
        status: updated.status,
        enabled: updated.enabled,
      },
      { workflowId: updated.id },
    );
    this.realtime.publish(tenantId, 'tree.changed', {
      folderId: updated.folderId,
      workflowId: updated.id,
    });
    await this.notifyLifecycleChanged(tenantId, updated.id);
    return toRoutineDto(updated);
  }

  /**
   * Проекции версии из графа v2 (V3-13): `NodeInstance`, `Edge` с портами `fromPort/toPort`
   * и `TriggerState` по TRIGGER-узлам с не-ручной `activation` (ключ — `nodeKey` узла).
   */
  private async materializeVersionRows(
    tx: Prisma.TransactionClient,
    tenantId: string,
    routineId: string,
    routineVersionId: string,
    graph: WorkflowGraph,
    nodesByKey: Map<string, { elementDefinitionId: string; config: unknown }>,
    preservedSecrets: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    for (const node of graph.nodes) {
      const meta = nodesByKey.get(node.id);
      if (!meta) continue;
      await tx.nodeInstance.create({
        data: {
          tenantId,
          workflowId: routineId,
          workflowVersionId: routineVersionId,
          nodeDefinitionId: meta.elementDefinitionId,
          nodeKey: node.id,
          label: node.label,
          config: meta.config as Prisma.InputJsonValue,
          contextMode: node.contextMode,
          preserveIncomingKind: node.preserveIncomingKind ?? true,
          status: node.status,
          approvedAt: node.approved ? new Date() : null,
          positionX: node.position.x,
          positionY: node.position.y,
        },
      });
    }
    for (const edge of graph.edges) {
      await tx.edge.create({
        data: {
          tenantId,
          workflowVersionId: routineVersionId,
          fromNodeKey: edge.from,
          toNodeKey: edge.to,
          fromPort: edge.fromPort,
          toPort: edge.toPort,
        },
      });
    }
    for (const node of graph.nodes) {
      const state = node.activation ? triggerStateOf(node.activation) : null;
      if (!state) continue;
      // V3-15: токен вебхука принадлежит узлу, а не версии — переносится в новую версию
      const preservedHash = preservedSecrets.get(node.id);
      const issued =
        state.type === 'WEBHOOK' && !preservedHash
          ? await tx.triggerState.findFirst({
              where: {
                tenantId,
                workflowId: routineId,
                nodeKey: node.id,
                secretHash: { not: null },
              },
              select: { secretHash: true },
            })
          : null;
      await tx.triggerState.create({
        data: {
          tenantId,
          workflowId: routineId,
          workflowVersionId: routineVersionId,
          triggerKey: node.id,
          nodeKey: node.id,
          type: state.type,
          secretHash: preservedHash ?? issued?.secretHash ?? null,
          enabled: node.disabled !== true,
          sourceNodeKey: node.id,
          config: state.config as Prisma.InputJsonValue,
          cursorFingerprint: computeCursorFingerprint(
            { type: state.legacyType ?? 'EVENT', sourceNodeId: node.id },
            nodesByKey.get(node.id)?.config,
          ),
        },
      });
    }
  }

  private async allocateUniqueSlug(
    tx: Prisma.TransactionClient,
    tenantId: string,
    baseSlug: string,
  ): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const candidate = i === 0 ? baseSlug : `${baseSlug.slice(0, 56)}-${i + 1}`;
      const existing = await tx.workflow.findUnique({
        where: { tenantId_slug: { tenantId, slug: candidate } },
        select: { id: true },
      });
      if (!existing) return candidate;
    }
    return `${baseSlug.slice(0, 48)}-${randomBytes(4).toString('hex')}`;
  }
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

function majorSemver(version: string): string {
  return version.split('.')[0] ?? version;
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
