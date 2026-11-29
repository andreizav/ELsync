import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module.js';
import { EngineModule } from '../engine/engine.module.js';
import { WorktreesModule } from '../worktrees/worktrees.module.js';
import { PREVIEW_COMMAND_RUNNER, PREVIEW_CONFIG, PREVIEW_SPAWN_FN } from './preview-build.js';
import { PreviewInstanceManager } from './preview-instance.manager.js';
import { PreviewModeGuard } from './preview-mode.guard.js';
import { PreviewProxyService } from './preview-proxy.service.js';
import { PreviewRunnerService } from './preview-runner.service.js';
import { PreviewController } from './preview.controller.js';

@Module({
  imports: [AuthModule, EngineModule, WorktreesModule],
  controllers: [PreviewController],
  providers: [
    { provide: PREVIEW_CONFIG, useValue: null },
    { provide: PREVIEW_COMMAND_RUNNER, useValue: null },
    { provide: PREVIEW_SPAWN_FN, useValue: null },
    PreviewInstanceManager,
    PreviewProxyService,
    PreviewRunnerService,
    { provide: APP_GUARD, useClass: PreviewModeGuard },
  ],
  exports: [PreviewInstanceManager, PreviewProxyService, PreviewRunnerService],
})
export class PreviewModule {}
