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
  UseInterceptors,
} from '@nestjs/common';
import {
  CloneRoutineRequestSchema,
  CreateRoutineRequestSchema,
  IdSchema,
  RoutineGraphSchema,
  RoutineImportRequestSchema,
  UpdateRoutineRequestSchema,
  type CloneRoutineRequest,
  type CreateRoutineRequest,
  type Routine,
  type RoutineDetail,
  type RoutineExport,
  type RoutineGraph,
  type RoutineImportRequest,
  type RoutineImportResponse,
  type RoutineVersionView,
  type UpdateRoutineRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction, scopeFromParam } from '../auth/decorators.js';
import { DeprecatedRouteInterceptor } from '../common/deprecated-route.interceptor.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { WorkflowDeletionService } from './workflow-deletion.service.js';
import { WorkflowsService } from './workflows.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/routines` (§8.2, T04) — алиас V2 для `/api/v1/workflows` до V3-28 (`Deprecation`). */
@Controller('routines')
@UseInterceptors(new DeprecatedRouteInterceptor('/api/v1/workflows'))
export class RoutinesLegacyController {
  constructor(
    private readonly routines: WorkflowsService,
    private readonly deletion: WorkflowDeletionService,
  ) {}

  @Post()
  @RequireAction('edit')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateRoutineRequestSchema)) body: CreateRoutineRequest,
  ): Promise<RoutineDetail> {
    return this.routines.create(origin.tenantId, body, { userId: origin.userId });
  }

  @Post('import')
  @RequireAction('edit')
  importRoutine(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(RoutineImportRequestSchema)) body: RoutineImportRequest,
  ): Promise<RoutineImportResponse> {
    return this.routines.importRoutine(origin.tenantId, body, { userId: origin.userId });
  }

  @Get(':id')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  detail(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<RoutineDetail> {
    return this.routines.getDetail(origin.tenantId, id);
  }

  @Patch(':id')
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  update(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateRoutineRequestSchema)) body: UpdateRoutineRequest,
  ): Promise<Routine> {
    return this.routines.update(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Put(':id/draft-graph')
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  saveDraftGraph(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(RoutineGraphSchema)) body: RoutineGraph,
  ): Promise<RoutineVersionView> {
    return this.routines.saveDraftGraph(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Get(':id/versions')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  versions(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<RoutineVersionView[]> {
    return this.routines.listVersions(origin.tenantId, id);
  }

  @Get(':id/versions/:v')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  version(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Param('v', ParseIntPipe) v: number,
  ): Promise<RoutineVersionView> {
    return this.routines.getVersion(origin.tenantId, id, v);
  }

  @Get(':id/export')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  exportRoutine(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<RoutineExport> {
    return this.routines.exportRoutine(origin.tenantId, id);
  }

  /** Клон создаёт новую рутину — как `POST /routines`, нужно `edit` на весь тенант. */
  @Post(':id/clone')
  @RequireAction('edit')
  clone(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(CloneRoutineRequestSchema)) body: CloneRoutineRequest,
  ): Promise<RoutineImportResponse> {
    return this.routines.clone(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  archive(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<Routine> {
    return this.routines.archive(origin.tenantId, id, { userId: origin.userId });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  async remove(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<void> {
    await this.deletion.deleteWorkflow(origin.tenantId, id, { userId: origin.userId });
  }
}
