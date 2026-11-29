import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  GoogleAuthUrlQuerySchema,
  GoogleCallbackQuerySchema,
  GooglePickerConfigQuerySchema,
  GoogleScopeUpgradeRequestSchema,
  IdSchema,
  type GoogleAccountView,
  type GoogleAuthUrlQuery,
  type GoogleAuthUrlResponse,
  type GoogleCallbackQuery,
  type GooglePickerConfigQuery,
  type GooglePickerConfigResponse,
  type GoogleScopeUpgradeRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../../auth/auth.types.js';
import { Origin, RequireAction, RequireOwner } from '../../auth/decorators.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { GoogleOAuthService } from './google-oauth.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/integrations/google` (§8.2, §13.5, T06). */
@Controller('integrations/google')
export class GoogleIntegrationsController {
  constructor(private readonly oauth: GoogleOAuthService) {}

  @Get('auth-url')
  @RequireAction('admin')
  @RequireOwner()
  authUrl(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(GoogleAuthUrlQuerySchema)) query: GoogleAuthUrlQuery,
  ): Promise<GoogleAuthUrlResponse> {
    return this.oauth.createAuthUrl(origin.tenantId, query);
  }

  @Get('callback')
  @RequireAction('admin')
  @RequireOwner()
  callback(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(GoogleCallbackQuerySchema)) query: GoogleCallbackQuery,
  ): Promise<GoogleAccountView> {
    return this.oauth.handleCallback(origin.tenantId, query, { userId: origin.userId });
  }

  @Get('accounts')
  @RequireAction('admin')
  listAccounts(@Origin() origin: RequestOrigin): Promise<GoogleAccountView[]> {
    return this.oauth.listAccounts(origin.tenantId);
  }

  @Delete('accounts/:id')
  @HttpCode(204)
  @RequireAction('admin')
  deleteAccount(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<void> {
    return this.oauth.deleteAccount(origin.tenantId, id, { userId: origin.userId });
  }

  @Post('accounts/:id/scope-upgrade')
  @HttpCode(200)
  @RequireAction('admin')
  @RequireOwner()
  scopeUpgrade(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(GoogleScopeUpgradeRequestSchema)) body: GoogleScopeUpgradeRequest,
  ): Promise<GoogleAuthUrlResponse> {
    return this.oauth.requestScopeUpgrade(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Get('picker-config')
  @RequireAction('admin')
  pickerConfig(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(GooglePickerConfigQuerySchema)) query: GooglePickerConfigQuery,
  ): Promise<GooglePickerConfigResponse> {
    return this.oauth.getPickerConfig(origin.tenantId, query.accountId);
  }
}
