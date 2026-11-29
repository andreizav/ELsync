import type { IncomingMessage, ServerResponse } from 'node:http';
import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import {
  McpToolCallRequestSchema,
  McpToolsListRequestSchema,
  type McpToolCallRequest,
  type McpToolCallResponse,
  type McpToolsListRequest,
  type McpToolsListResponse,
} from '@elsync/shared';
import { Public } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CurrentMcpToken, McpBearerGuard } from './mcp-bearer.guard.js';
import type { VerifiedMcpToken } from './mcp-token.service.js';
import { McpToolsService } from './mcp-tools.service.js';

/**
 * HTTP MCP-шлюз (`/api/v1/mcp/tools/list`, `/api/v1/mcp/tools/call`, §10.3, T08b).
 * Использует `@Public()` для обхода обычного `AuthGuard (LOCAL_OWNER)` и полностью
 * защищён `McpBearerGuard` (`Authorization: Bearer <mcp token>`).
 */
@Controller('mcp')
@Public()
@UseGuards(McpBearerGuard)
export class McpController {
  constructor(private readonly tools: McpToolsService) {}

  @Post('tools/list')
  @HttpCode(200)
  listTools(
    @CurrentMcpToken() token: VerifiedMcpToken,
    @Body(new ZodValidationPipe(McpToolsListRequestSchema.default({})))
    body: McpToolsListRequest,
  ): Promise<McpToolsListResponse> {
    return this.tools.listTools(token, body);
  }

  @Post('tools/call')
  @HttpCode(200)
  callTool(
    @CurrentMcpToken() token: VerifiedMcpToken,
    @Body(new ZodValidationPipe(McpToolCallRequestSchema)) body: McpToolCallRequest,
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<McpToolCallResponse> {
    // ask_user может ждать ответ пользователя 15+ минут — отключаем стандартный таймаут сокета.
    req.setTimeout(0);
    res.setTimeout(0);

    const ac = new AbortController();
    const onClose = (): void => {
      if (!res.writableEnded) {
        ac.abort();
      }
    };
    res.on('close', onClose);

    return this.tools.callTool(token, body, ac.signal).finally(() => {
      res.off('close', onClose);
    });
  }
}
