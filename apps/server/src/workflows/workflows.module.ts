import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module.js';
import { FoldersController } from './folders.controller.js';
import { FoldersService } from './folders.service.js';
import { GraphValidatorService } from './graph-validator.service.js';
import { RoutinesLegacyController } from './routines-legacy.controller.js';
import { WorkflowsV3Service } from './workflows-v3.service.js';
import { WorkflowsController } from './workflows.controller.js';
import { WorkflowsService } from './workflows.service.js';

@Module({
  imports: [NodesModule],
  controllers: [FoldersController, WorkflowsController, RoutinesLegacyController],
  providers: [GraphValidatorService, FoldersService, WorkflowsService, WorkflowsV3Service],
  exports: [GraphValidatorService, FoldersService, WorkflowsService],
})
export class WorkflowsModule {}
