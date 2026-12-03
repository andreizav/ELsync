import { Injectable } from '@nestjs/common';
import {
  GraphDowngradeError,
  RoutineExportSchema,
  migrateGraphV2toV1,
  migrateRoutineExport,
  parseWorkflowImport,
  resolveNodeKey,
  workflowDetailFromRoutine,
  workflowExportToRoutineExport,
  workflowFromRoutine,
  workflowVersionFromRoutine,
  type CloneWorkflowRequest,
  type CreateWorkflowRequest,
  type ElementKind,
  type MigrateGraphOptions,
  type RoutineImportResponse,
  type UpdateWorkflowRequest,
  type Workflow,
  type WorkflowDetail,
  type WorkflowExport,
  type WorkflowGraph,
  type WorkflowImportRequest,
  type WorkflowImportResponse,
  type WorkflowVersion,
} from '@elsync/shared';
import type { AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import { WorkflowsService, toRoutineDto } from './workflows.service.js';

/**
 * REST V3 `/api/v1/workflows/*` (V3-06): тонкий слой над `WorkflowsService`, отдающий контракты
 * V3 (`Workflow`, граф v2). Движок до V3-13 хранит граф v1 — запись идёт через
 * `migrateGraphV2toV1`, чтение — через `migrateGraphV1toV2` с видами узлов из каталога.
 */
@Injectable()
export class WorkflowsV3Service {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowsService,
    private readonly registry: NodeRegistry,
  ) {}

  async list(tenantId: string): Promise<Workflow[]> {
    const rows = await this.prisma.workflow.findMany({
      where: { tenantId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => workflowFromRoutine(toRoutineDto(row), row.namespace));
  }

  async detail(tenantId: string, id: string): Promise<WorkflowDetail> {
    const detail = await this.workflows.getDetail(tenantId, id);
    return workflowDetailFromRoutine(detail, {
      ...(await this.graphOptions(tenantId)),
      namespace: await this.namespaceOf(tenantId, id),
    });
  }

  async create(
    tenantId: string,
    body: CreateWorkflowRequest,
    actor: AuditActor,
  ): Promise<WorkflowDetail> {
    const created = await this.workflows.create(tenantId, body, actor);
    return this.detail(tenantId, created.routine.id);
  }

  async update(
    tenantId: string,
    id: string,
    body: UpdateWorkflowRequest,
    actor: AuditActor,
  ): Promise<Workflow> {
    const routine = await this.workflows.update(tenantId, id, body, actor);
    return workflowFromRoutine(routine, await this.namespaceOf(tenantId, id));
  }

  async saveDraftGraph(
    tenantId: string,
    id: string,
    graph: WorkflowGraph,
    actor: AuditActor,
  ): Promise<WorkflowVersion> {
    const current = await this.workflows.getDetail(tenantId, id);
    const previous = (current.draftVersion ?? current.publishedVersion)?.graph ?? null;
    const { elementKeyOf } = await this.catalogKeys(tenantId);
    let v1;
    try {
      v1 = migrateGraphV2toV1(graph, previous, elementKeyOf);
    } catch (error) {
      if (error instanceof GraphDowngradeError) {
        throw new ElsyncError(
          'WORKFLOW_ACTIVATION_INVALID',
          error.message,
          { nodeId: error.nodeId },
          { status: 400 },
        );
      }
      throw error;
    }
    const version = await this.workflows.saveDraftGraph(tenantId, id, v1, actor);
    return workflowVersionFromRoutine(version, await this.graphOptions(tenantId));
  }

  async versions(tenantId: string, id: string): Promise<WorkflowVersion[]> {
    const options = await this.graphOptions(tenantId);
    const versions = await this.workflows.listVersions(tenantId, id);
    return versions.map((v) => workflowVersionFromRoutine(v, options));
  }

  async version(tenantId: string, id: string, v: number): Promise<WorkflowVersion> {
    return workflowVersionFromRoutine(
      await this.workflows.getVersion(tenantId, id, v),
      await this.graphOptions(tenantId),
    );
  }

  async exportWorkflow(tenantId: string, id: string): Promise<WorkflowExport> {
    return migrateRoutineExport(
      await this.workflows.exportRoutine(tenantId, id),
      await this.graphOptions(tenantId),
    );
  }

  async importWorkflow(
    tenantId: string,
    body: WorkflowImportRequest,
    actor: AuditActor,
  ): Promise<WorkflowImportResponse> {
    const options = await this.graphOptions(tenantId);
    let bundle;
    try {
      bundle = workflowExportToRoutineExport(parseWorkflowImport(body.bundle, options));
    } catch (error) {
      throw new ElsyncError(
        'WORKFLOW_IMPORT_INVALID',
        'Файл не является экспортом elsync.workflow v2 или elsync.routine v1',
        { reason: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
    const result = await this.workflows.importRoutine(
      tenantId,
      {
        folderId: body.folderId,
        bundle: RoutineExportSchema.parse(bundle),
        ...(body.slug !== undefined && { slug: body.slug }),
        ...(body.name !== undefined && { name: body.name }),
      },
      actor,
    );
    return this.toImportResponse(tenantId, result, options);
  }

  async clone(
    tenantId: string,
    id: string,
    body: CloneWorkflowRequest,
    actor: AuditActor,
  ): Promise<WorkflowImportResponse> {
    const result = await this.workflows.clone(tenantId, id, body, actor);
    return this.toImportResponse(tenantId, result, await this.graphOptions(tenantId));
  }

  async archive(tenantId: string, id: string, actor: AuditActor): Promise<Workflow> {
    const routine = await this.workflows.archive(tenantId, id, actor);
    return workflowFromRoutine(routine, await this.namespaceOf(tenantId, id));
  }

  private async toImportResponse(
    tenantId: string,
    result: RoutineImportResponse,
    options: MigrateGraphOptions,
  ): Promise<WorkflowImportResponse> {
    return {
      workflow: workflowFromRoutine(
        result.routine,
        await this.namespaceOf(tenantId, result.routine.id),
      ),
      draftVersion: workflowVersionFromRoutine(result.draftVersion, options),
      missingNodes: result.missingElements,
    };
  }

  private async namespaceOf(tenantId: string, id: string): Promise<string> {
    const row = await this.prisma.workflow.findFirst({
      where: { id, tenantId },
      select: { namespace: true },
    });
    return row?.namespace ?? 'default';
  }

  /** Вид узла V2 по ключу — из каталога tenant (точнее, чем угадывание по суффиксу). */
  private async graphOptions(tenantId: string): Promise<MigrateGraphOptions> {
    return { elementKind: (await this.catalogKeys(tenantId)).elementKind };
  }

  /**
   * Каталог tenant в обе стороны: вид по ключу строки и ключ строки по V3-`nodeType`
   * (сгенерированный V2-узел `x.y` виден в V3 как `x.y.action` — запись должна найти `x.y`).
   */
  private async catalogKeys(tenantId: string): Promise<{
    elementKind: (key: string) => ElementKind | undefined;
    elementKeyOf: (nodeType: string) => string;
  }> {
    const catalog = await this.registry.listCatalog(tenantId);
    const kinds = new Map<string, ElementKind>(
      catalog.map((item) => [item.manifest.key, item.manifest.kind]),
    );
    const byNodeType = new Map<string, string>(
      catalog.map((item) => [
        resolveNodeKey(item.manifest.key, item.manifest.kind),
        item.manifest.key,
      ]),
    );
    return {
      elementKind: (key) => kinds.get(key),
      elementKeyOf: (nodeType) => byNodeType.get(nodeType) ?? nodeType,
    };
  }
}
