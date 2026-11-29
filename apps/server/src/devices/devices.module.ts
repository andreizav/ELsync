import { Global, Module } from '@nestjs/common';
import { DevicesController, FsController } from './devices.controller.js';
import { DevicesService } from './devices.service.js';
import { FsRootsService } from './fs-roots.service.js';

@Global()
@Module({
  controllers: [DevicesController, FsController],
  providers: [DevicesService, FsRootsService],
  exports: [DevicesService, FsRootsService],
})
export class DevicesModule {}
