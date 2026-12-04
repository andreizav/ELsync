import { Injectable } from '@nestjs/common';
import {
  WorkflowDetailSchema,
  WorkflowExportSchema,
  parseWorkflowImport,
  workflowFromRoutine,
  type CloneWorkflowRequest,
  type CreateWorkflowRequest,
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
import { GraphValidatorService } from './graph-validator.service.js';
import { toWorkflowGraphV2 } from './stored-graph.js';
import { WorkflowDeletionService } from './workflow-deletion.service.js';
import { WorkflowsService, toRoutineDto } from './workflows.service.js';

/**
 * REST V3 `/api/v1/workflows/*` (V3-06): тонкий слой над `WorkflowsService`, отдающий контракты
 * V3 (`Workflow`, граф v2). С V3-13 движок хранит граф v2 нативно — без мостов v1 ↔ v2.
 */
@Injectable()
export class WorkflowsV3Service {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowsService,
    private readonly validator: GraphValidatorService,
    private readonly deletion: WorkflowDeletionService,
  ) {}

  async list(tenantId: string): Promise<Workflow[]> {
    const rows = await this.prisma.workflow.findMany({
      where: { tenantId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => workflowFromRoutine(toRoutineDto(row), row.namespace));
  }

  async detail(tenantId: string, id: string): Promise<WorkflowDetail> {
    const { routine, draft, published } = await this.workflows.getVersionRowsV3(tenantId, id);
    return WorkflowDetailSchema.parse({
      workflow: workflowFromRoutine(toRoutineDto(routine), routine.namespace),
      draftVersion: draft,
      publishedVersion: published,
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

  /** Граф v2 сохраняется как есть (V3-13: временный downgrade `migrateGraphV2toV1` снят). */
  async saveDraftGraph(
    tenantId: string,
    id: string,
    graph: WorkflowGraph,
    actor: AuditActor,
  ): Promise<WorkflowVersion> {
    const saved = await this.workflows.saveDraftGraph(tenantId, id, graph, actor);
    const versions = await this.workflows.listVersionsV3(tenantId, id);
    const version = versions.find((v) => v.id === saved.id);
    if (!version) {
      throw new ElsyncError('ROUTINE_VERSION_NOT_FOUND', 'Версия не найдена', { id: saved.id });
    }
    return version;
  }

  versions(tenantId: string, id: string): Promise<WorkflowVersion[]> {
    return this.workflows.listVersionsV3(tenantId, id);
  }

  version(tenantId: string, id: string, v: number): Promise<WorkflowVersion> {
    return this.workflows.getVersionV3(tenantId, id, v);
  }

  async exportWorkflow(tenantId: string, id: string): Promise<WorkflowExport> {
    const { routine, draft, published } = await this.workflows.getVersionRowsV3(tenantId, id);
    const version = draft ?? published;
    if (!version) {
      throw new ElsyncError(
        'ROUTINE_VERSION_NOT_FOUND',
        'У сценария нет версий',
        { id },
        { status: 404 },
      );
    }
    const nodes = new Map<string, { key: string; version: string }>();
    for (const node of version.graph.nodes) {
      nodes.set(`${node.nodeType}@${node.nodeVersion}`, {
        key: node.nodeType,
        version: node.nodeVersion,
      });
    }
    const dto = toRoutineDto(routine);
    return WorkflowExportSchema.parse({
      format: 'elsync.workflow',
      formatVersion: 2,
      exportedAt: new Date().toISOString(),
      workflow: {
        name: dto.name,
        slug: dto.slug,
        ...(dto.description !== undefined && { description: dto.description }),
        executionMode: dto.executionMode,
        concurrency: dto.concurrency,
        priority: dto.priority,
      },
      graph: version.graph,
      nodes: [...nodes.values()],
    });
  }

  async importWorkflow(
    tenantId: string,
    body: WorkflowImportRequest,
    actor: AuditActor,
  ): Promise<WorkflowImportResponse> {
    const keys = await this.validator.catalogKeys(tenantId);
    let bundle: WorkflowExport;
    try {
      bundle = parseWorkflowImport(body.bundle, { elementKind: keys.elementKind });
      toWorkflowGraphV2(bundle.graph, keys);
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
        bundle: { routine: bundle.workflow, graph: bundle.graph },
        ...(body.slug !== undefined && { slug: body.slug }),
        ...(body.name !== undefined && { name: body.name }),
      },
      actor,
    );
    return this.toImportResponse(tenantId, result);
  }

  async clone(
    tenantId: string,
    id: string,
    body: CloneWorkflowRequest,
    actor: AuditActor,
  ): Promise<WorkflowImportResponse> {
    const result = await this.workflows.clone(tenantId, id, body, actor);
    return this.toImportResponse(tenantId, result);
  }

  async archive(tenantId: string, id: string, actor: AuditActor): Promise<Workflow> {
    const routine = await this.workflows.archive(tenantId, id, actor);
    return workflowFromRoutine(routine, await this.namespaceOf(tenantId, id));
  }

  remove(tenantId: string, id: string, actor: AuditActor): Promise<void> {
    return this.deletion.deleteWorkflow(tenantId, id, actor);
  }

  private async toImportResponse(
    tenantId: string,
    result: RoutineImportResponse,
  ): Promise<WorkflowImportResponse> {
    const detail = await this.workflows.getVersionRowsV3(tenantId, result.routine.id);
    if (!detail.draft) {
      throw new ElsyncError('ROUTINE_VERSION_NOT_FOUND', 'Черновик импорта не найден', {
        id: result.routine.id,
      });
    }
    return {
      workflow: workflowFromRoutine(result.routine, detail.routine.namespace),
      draftVersion: detail.draft,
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
}
