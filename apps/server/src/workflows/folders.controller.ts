import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  CreateFolderRequestSchema,
  DeleteFolderQuerySchema,
  IdSchema,
  UpdateFolderRequestSchema,
  type CreateFolderRequest,
  type DeleteFolderQuery,
  type Folder,
  type FolderTreeNode,
  type UpdateFolderRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction, scopeFromParam } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { FoldersService } from './folders.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/folders` (§8.2, T04). */
@Controller('folders')
export class FoldersController {
  constructor(private readonly folders: FoldersService) {}

  @Get('tree')
  @RequireAction('view')
  tree(@Origin() origin: RequestOrigin): Promise<FolderTreeNode[]> {
    return this.folders.getTree(origin.tenantId);
  }

  @Post()
  @RequireAction('edit')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateFolderRequestSchema)) body: CreateFolderRequest,
  ): Promise<Folder> {
    return this.folders.create(origin.tenantId, body, { userId: origin.userId });
  }

  @Patch(':id')
  @RequireAction('edit', { scopes: scopeFromParam('folder') })
  update(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateFolderRequestSchema)) body: UpdateFolderRequest,
  ): Promise<Folder> {
    return this.folders.update(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAction('edit', { scopes: scopeFromParam('folder') })
  async remove(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Query(new ZodValidationPipe(DeleteFolderQuerySchema)) query: DeleteFolderQuery,
  ): Promise<void> {
    await this.folders.delete(origin.tenantId, id, { userId: origin.userId }, query);
  }
}
