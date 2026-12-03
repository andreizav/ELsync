import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module.js';
import { EngineModule } from '../engine/engine.module.js';
import { AlertsController } from './alerts.controller.js';
import { AlertsService } from './alerts.service.js';

@Module({
  imports: [NodesModule, EngineModule],
  controllers: [AlertsController],
  providers: [AlertsService],
  exports: [AlertsService],
})
export class AlertsModule {}
