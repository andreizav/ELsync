import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  AnswerUserInputSecretRequestSchema,
  IdSchema,
  UserInputAnswerSchema,
  UserInputRequestsQuerySchema,
  type AnswerUserInputSecretRequest,
  type AnswerUserInputSecretResponse,
  type UserInputAnswer,
  type UserInputRequest,
  type UserInputRequestsQuery,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { UserInputRequestsService } from './user-input-requests.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/user-input-requests` — интерактивные карточки запросов агента (§8.2, T08b). */
@Controller('user-input-requests')
export class UserInputRequestsController {
  constructor(private readonly userInputRequests: UserInputRequestsService) {}

  @Get()
  @RequireAction('view')
  list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(UserInputRequestsQuerySchema)) query: UserInputRequestsQuery,
  ): Promise<UserInputRequest[]> {
    return this.userInputRequests.list(origin.tenantId, query);
  }

  @Post(':id/answer')
  @HttpCode(200)
  @RequireAction('edit')
  answer(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UserInputAnswerSchema)) body: UserInputAnswer,
  ): Promise<UserInputRequest> {
    return this.userInputRequests.answer(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Post(':id/secret')
  @HttpCode(200)
  @RequireAction('admin')
  answerSecret(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(AnswerUserInputSecretRequestSchema))
    body: AnswerUserInputSecretRequest,
  ): Promise<AnswerUserInputSecretResponse> {
    return this.userInputRequests.answerSecret(origin.tenantId, id, body.value, {
      userId: origin.userId,
    });
  }
}
