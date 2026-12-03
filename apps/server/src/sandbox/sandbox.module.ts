import { Module } from '@nestjs/common';
import { QuickJsSandboxService } from './quickjs-sandbox.service.js';
import { SandboxController } from './sandbox.controller.js';

@Module({
  controllers: [SandboxController],
  providers: [QuickJsSandboxService],
  exports: [QuickJsSandboxService],
})
export class SandboxModule {}
