import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  ConfirmStepRequestSchema,
  CreateRunRequestSchema,
  IdSchema,
  RunStepsQuerySchema,
  RunsQuerySchema,
  type ConfirmStepRequest,
  type CreateRunRequest,
  type PayloadSnapshotView,
  type RunStepView,
  type RunStepsQuery,
  type RunView,
  type RunsQuery,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction, scopeFromParam } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { RunsService } from './runs.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/routines/:id/runs` и `/api/v1/runs/*` (§8.2, T04). */
@Controller()
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Post('routines/:id/runs')
  @RequireAction('run', { scopes: scopeFromParam('routine') })
  start(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) routineId: string,
    @Body(new ZodValidationPipe(CreateRunRequestSchema)) body: CreateRunRequest,
  ): Promise<RunView> {
    return this.runs.startManualRun(origin, routineId, body);
  }

  @Get('runs')
  @RequireAction('view')
  list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(RunsQuerySchema)) query: RunsQuery,
  ): Promise<RunView[]> {
    return this.runs.list(origin.tenantId, query);
  }

  @Get('runs/:id')
  @RequireAction('view')
  getById(@Origin() origin: RequestOrigin, @Param('id', idPipe) runId: string): Promise<RunView> {
    return this.runs.getById(origin.tenantId, runId);
  }

  @Get('runs/:id/steps')
  @RequireAction('view')
  steps(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) runId: string,
    @Query(new ZodValidationPipe(RunStepsQuerySchema)) query: RunStepsQuery,
  ): Promise<RunStepView[]> {
    return this.runs.listSteps(origin.tenantId, runId, query);
  }

  @Get('runs/:id/snapshots/:snapshotId')
  @RequireAction('view')
  snapshot(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) runId: string,
    @Param('snapshotId', idPipe) snapshotId: string,
  ): Promise<PayloadSnapshotView> {
    return this.runs.getSnapshot(origin.tenantId, runId, snapshotId);
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  @RequireAction('run')
  cancel(@Origin() origin: RequestOrigin, @Param('id', idPipe) runId: string): Promise<RunView> {
    return this.runs.cancel(origin.tenantId, runId, { userId: origin.userId });
  }

  @Post('runs/:id/steps/:stepId/confirm')
  @HttpCode(200)
  @RequireAction('run')
  confirm(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) runId: string,
    @Param('stepId', idPipe) stepId: string,
    @Body(new ZodValidationPipe(ConfirmStepRequestSchema)) body: ConfirmStepRequest,
  ): Promise<RunView> {
    return this.runs.confirmStep(origin.tenantId, runId, stepId, body.decision, {
      userId: origin.userId,
    });
  }
}
