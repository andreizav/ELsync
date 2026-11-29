import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  AlertActionRequestSchema,
  AlertReplyRequestSchema,
  AlertsQuerySchema,
  IdSchema,
  type Alert,
  type AlertActionRequest,
  type AlertReplyRequest,
  type AlertsQuery,
} from '@elsync/shared';
import type { AuthContext, RequestOrigin } from '../auth/auth.types.js';
import { CurrentAuth, Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AlertsService } from './alerts.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/alerts` (§8.2, T04). */
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  @RequireAction('view')
  list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(AlertsQuerySchema)) query: AlertsQuery,
  ): Promise<Alert[]> {
    return this.alerts.list(origin.tenantId, query);
  }

  @Get(':id')
  @RequireAction('view')
  getById(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<Alert> {
    return this.alerts.getById(origin.tenantId, id);
  }

  @Post(':id/actions')
  @HttpCode(200)
  @RequireAction('run')
  action(
    @CurrentAuth() auth: AuthContext,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(AlertActionRequestSchema)) body: AlertActionRequest,
  ): Promise<Alert> {
    return this.alerts.applyAction(auth, id, body);
  }

  @Post(':id/reply')
  @HttpCode(200)
  @RequireAction('run')
  reply(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(AlertReplyRequestSchema)) body: AlertReplyRequest,
  ): Promise<Alert> {
    return this.alerts.reply(origin.tenantId, id, body, { userId: origin.userId });
  }
}
