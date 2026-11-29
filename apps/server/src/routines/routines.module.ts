import { Module } from '@nestjs/common';
import { ElementsModule } from '../elements/elements.module.js';
import { FoldersController } from './folders.controller.js';
import { FoldersService } from './folders.service.js';
import { GraphValidatorService } from './graph-validator.service.js';
import { RoutinesController } from './routines.controller.js';
import { RoutinesService } from './routines.service.js';

@Module({
  imports: [ElementsModule],
  controllers: [FoldersController, RoutinesController],
  providers: [GraphValidatorService, FoldersService, RoutinesService],
  exports: [GraphValidatorService, FoldersService, RoutinesService],
})
export class RoutinesModule {}
