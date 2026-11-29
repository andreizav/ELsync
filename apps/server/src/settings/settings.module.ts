import { Body, Controller, Get, Module, Param, Put } from '@nestjs/common';
import {
  PutSettingValueRequestSchema,
  SettingKeySchema,
  type PutSettingValueRequest,
  type SettingDefinition,
  type SettingValueView,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { SettingsService } from './settings.service.js';

/** `/api/v1/settings/*` (§8.2, T03). */
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('definitions')
  @RequireAction('view')
  definitions(@Origin() origin: RequestOrigin): Promise<SettingDefinition[]> {
    return this.settings.listDefinitions(origin.tenantId);
  }

  /** Значения секретов маскируются (`••••last4`). */
  @Get('values')
  @RequireAction('view')
  values(@Origin() origin: RequestOrigin): Promise<SettingValueView[]> {
    return this.settings.listValues(origin.tenantId);
  }

  @Put('values/:key')
  @RequireAction('admin')
  put(
    @Origin() origin: RequestOrigin,
    @Param('key', new ZodValidationPipe(SettingKeySchema)) key: string,
    @Body(new ZodValidationPipe(PutSettingValueRequestSchema)) body: PutSettingValueRequest,
  ): Promise<SettingValueView> {
    return this.settings.putValue(origin.tenantId, key, body.value, { userId: origin.userId });
  }
}

@Module({
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
