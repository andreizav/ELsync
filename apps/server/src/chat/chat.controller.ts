import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  CreateChatThreadRequestSchema,
  IdSchema,
  PostChatMessageRequestSchema,
  UpdateChatThreadRequestSchema,
  type ChatMessage,
  type ChatThread,
  type ChatWorkState,
  type CreateChatThreadRequest,
  type PostChatMessageRequest,
  type PostChatMessageResponse,
  type UpdateChatThreadRequest,
} from '@elsync/shared';
import type { AuthContext, RequestOrigin } from '../auth/auth.types.js';
import { CurrentAuth, Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ChatWorkService } from './chat-work.service.js';
import { ChatService } from './chat.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/chat` — Чат проекта (§3.7, §8.2, T08a). */
@Controller('chat')
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly work: ChatWorkService,
  ) {}

  @Get('threads')
  @RequireAction('view')
  listThreads(@Origin() origin: RequestOrigin): Promise<ChatThread[]> {
    return this.chat.listThreads(origin.tenantId);
  }

  @Get('threads/:id')
  @RequireAction('view')
  getThread(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<ChatThread> {
    return this.chat.getThread(origin.tenantId, id);
  }

  @Post('threads')
  @RequireAction('edit')
  createThread(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateChatThreadRequestSchema)) body: CreateChatThreadRequest,
  ): Promise<ChatThread> {
    return this.chat.createThread(origin.tenantId, body);
  }

  @Patch('threads/:id')
  @RequireAction('edit')
  updateThread(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateChatThreadRequestSchema)) body: UpdateChatThreadRequest,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<ChatThread> {
    return this.chat.updateThread(origin.tenantId, id, body, auth?.user.role ?? 'OWNER');
  }

  @Delete('threads/:id')
  @HttpCode(204)
  @RequireAction('edit')
  async deleteThread(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<void> {
    await this.chat.deleteThread(origin.tenantId, id);
  }

  /** WORK-сессия треда: ветка-worktree, дифф, превью (`null` — ветки нет). */
  @Get('threads/:id/work')
  @RequireAction('view')
  getWork(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<ChatWorkState> {
    return this.work.getState(origin.tenantId, id);
  }

  @Get('threads/:id/messages')
  @RequireAction('view')
  listMessages(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<ChatMessage[]> {
    return this.chat.listMessages(origin.tenantId, id);
  }

  @Post('threads/:id/messages')
  @HttpCode(200)
  @RequireAction('edit')
  postMessage(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(PostChatMessageRequestSchema)) body: PostChatMessageRequest,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<PostChatMessageResponse> {
    return this.chat.postMessage(
      origin.tenantId,
      id,
      body,
      { userId: origin.userId },
      auth?.user.role ?? 'OWNER',
    );
  }
}
