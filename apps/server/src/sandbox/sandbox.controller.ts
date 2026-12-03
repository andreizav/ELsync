import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  SandboxEvalRequestSchema,
  type SandboxEvalRequest,
  type SandboxEvalResponse,
} from '@elsync/shared';
import { RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { QuickJsSandboxService } from './quickjs-sandbox.service.js';

/** `POST /api/v1/sandbox/eval` (spec §10.1, V3-16) — «▶ Проверить на последнем входе» в инспекторе. */
@Controller('sandbox')
export class SandboxController {
  constructor(private readonly sandbox: QuickJsSandboxService) {}

  @Post('eval')
  @HttpCode(200)
  @RequireAction('edit')
  eval(
    @Body(new ZodValidationPipe(SandboxEvalRequestSchema)) body: SandboxEvalRequest,
  ): Promise<SandboxEvalResponse> {
    return this.sandbox.run(body);
  }
}
