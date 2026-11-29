import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  CreateDeviceRequestSchema,
  FsBrowseQuerySchema,
  IdSchema,
  UpdateDeviceRequestSchema,
  type CreateDeviceRequest,
  type Device,
  type FsBrowseQuery,
  type FsBrowseResponse,
  type UpdateDeviceRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { DevicesService } from './devices.service.js';
import { FsRootsService } from './fs-roots.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/devices` (§8.2, T05). */
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @RequireAction('view')
  list(@Origin() origin: RequestOrigin): Promise<Device[]> {
    return this.devices.list(origin.tenantId);
  }

  @Get(':id')
  @RequireAction('view')
  getById(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<Device> {
    return this.devices.getById(origin.tenantId, id);
  }

  @Post()
  @RequireAction('admin')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateDeviceRequestSchema)) body: CreateDeviceRequest,
  ): Promise<Device> {
    return this.devices.create(origin.tenantId, body, { userId: origin.userId });
  }

  @Patch(':id')
  @RequireAction('admin')
  update(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateDeviceRequestSchema)) body: UpdateDeviceRequest,
  ): Promise<Device> {
    return this.devices.update(origin.tenantId, id, body, { userId: origin.userId });
  }
}

/** `/api/v1/fs/browse` (§8.2, T05). */
@Controller('fs')
export class FsController {
  constructor(private readonly fsRoots: FsRootsService) {}

  @Get('browse')
  @RequireAction('admin')
  browse(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(FsBrowseQuerySchema)) query: FsBrowseQuery,
  ): Promise<FsBrowseResponse> {
    return this.fsRoots.browse(origin.tenantId, query);
  }
}
