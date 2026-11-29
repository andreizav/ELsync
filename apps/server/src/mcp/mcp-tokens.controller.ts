import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  CreateMcpAccessTokenRequestSchema,
  IdSchema,
  McpTokenKindSchema,
  type CreateMcpAccessTokenRequest,
  type CreateMcpAccessTokenResponse,
  type McpAccessTokenView,
  type McpTokenKind,
} from '@elsync/shared';
import { z } from 'zod';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { McpTokenService } from './mcp-token.service.js';

const McpTokensQuerySchema = z.strictObject({
  kind: McpTokenKindSchema.optional(),
});

/** `/api/v1/mcp-tokens` — управление токенами доступа MCP (§8.2, §10.3, T08b). */
@Controller('mcp-tokens')
export class McpTokensController {
  constructor(private readonly mcpTokens: McpTokenService) {}

  @Get()
  @RequireAction('admin')
  list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(McpTokensQuerySchema)) query: { kind?: McpTokenKind },
  ): Promise<McpAccessTokenView[]> {
    return this.mcpTokens.listTokens(origin.tenantId, query.kind);
  }

  @Post()
  @RequireAction('admin')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateMcpAccessTokenRequestSchema))
    body: CreateMcpAccessTokenRequest,
  ): Promise<CreateMcpAccessTokenResponse> {
    const expiresAt =
      body.expiresInDays !== undefined
        ? new Date(Date.now() + body.expiresInDays * 86_400_000)
        : null;
    return this.mcpTokens.issueElementToken(
      origin.tenantId,
      {
        label: body.label,
        elementKeys: body.elementKeys,
        expiresAt,
      },
      { userId: origin.userId },
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAction('admin')
  async revoke(
    @Origin() origin: RequestOrigin,
    @Param('id', new ZodValidationPipe(IdSchema)) id: string,
  ): Promise<void> {
    await this.mcpTokens.revokeToken(origin.tenantId, id, { userId: origin.userId });
  }
}
