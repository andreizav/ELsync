import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  CloneWorkflowRequestSchema,
  CreateWorkflowRequestSchema,
  IdSchema,
  UpdateWorkflowRequestSchema,
  WorkflowGraphSchema,
  WorkflowImportRequestSchema,
  type CloneWorkflowRequest,
  type CreateWorkflowRequest,
  type UpdateWorkflowRequest,
  type Workflow,
  type WorkflowDetail,
  type WorkflowExport,
  type WorkflowGraph,
  type WorkflowImportRequest,
  type WorkflowImportResponse,
  type WorkflowVersion,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction, scopeFromParam } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { WorkflowsV3Service } from './workflows-v3.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/workflows` — REST V3 (spec §8.2, V3-06). Алиас V2 — `/routines/*` (до V3-28). */
@Controller('workflows')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsV3Service) {}

  @Get()
  @RequireAction('view')
  list(@Origin() origin: RequestOrigin): Promise<Workflow[]> {
    return this.workflows.list(origin.tenantId);
  }

  @Post()
  @RequireAction('edit')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateWorkflowRequestSchema)) body: CreateWorkflowRequest,
  ): Promise<WorkflowDetail> {
    return this.workflows.create(origin.tenantId, body, { userId: origin.userId });
  }

  @Post('import')
  @RequireAction('edit')
  importWorkflow(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(WorkflowImportRequestSchema)) body: WorkflowImportRequest,
  ): Promise<WorkflowImportResponse> {
    return this.workflows.importWorkflow(origin.tenantId, body, { userId: origin.userId });
  }

  @Get(':id')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  detail(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<WorkflowDetail> {
    return this.workflows.detail(origin.tenantId, id);
  }

  @Patch(':id')
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  update(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateWorkflowRequestSchema)) body: UpdateWorkflowRequest,
  ): Promise<Workflow> {
    return this.workflows.update(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Put(':id/draft-graph')
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  saveDraftGraph(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(WorkflowGraphSchema)) body: WorkflowGraph,
  ): Promise<WorkflowVersion> {
    return this.workflows.saveDraftGraph(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Get(':id/versions')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  versions(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<WorkflowVersion[]> {
    return this.workflows.versions(origin.tenantId, id);
  }

  @Get(':id/versions/:v')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  version(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Param('v', ParseIntPipe) v: number,
  ): Promise<WorkflowVersion> {
    return this.workflows.version(origin.tenantId, id, v);
  }

  @Get(':id/export')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  exportWorkflow(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<WorkflowExport> {
    return this.workflows.exportWorkflow(origin.tenantId, id);
  }

  @Post(':id/clone')
  @RequireAction('edit')
  clone(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(CloneWorkflowRequestSchema)) body: CloneWorkflowRequest,
  ): Promise<WorkflowImportResponse> {
    return this.workflows.clone(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  archive(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<Workflow> {
    return this.workflows.archive(origin.tenantId, id, { userId: origin.userId });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  async remove(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<void> {
    await this.workflows.remove(origin.tenantId, id, { userId: origin.userId });
  }
}
