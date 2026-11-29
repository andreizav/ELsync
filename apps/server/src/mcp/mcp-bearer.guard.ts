import {
  createParamDecorator,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { ElsyncRequest } from '../auth/auth.types.js';
import { ElsyncError } from '../common/elsync-error.js';
import { McpTokenService, type VerifiedMcpToken } from './mcp-token.service.js';

export interface McpAuthenticatedRequest extends ElsyncRequest {
  mcpToken?: VerifiedMcpToken;
}

function extractBearerToken(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Guard для HTTP MCP-шлюза (`/api/v1/mcp/*`, §10.3):
 * аутентифицируется ТОЛЬКО по `Authorization: Bearer <mcp token>` через `McpTokenService.verifyOrThrow`.
 * Никогда не использует `LOCAL_OWNER`.
 */
@Injectable()
export class McpBearerGuard implements CanActivate {
  constructor(private readonly mcpTokens: McpTokenService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return false;
    const req = ctx.switchToHttp().getRequest<McpAuthenticatedRequest>();
    const token = extractBearerToken(req.headers['authorization']);
    if (!token) {
      throw new ElsyncError(
        'MCP_TOKEN_MISSING',
        'Требуется токен доступа MCP в заголовке Authorization: Bearer <token>',
        undefined,
        { status: 401 },
      );
    }
    req.mcpToken = await this.mcpTokens.verifyOrThrow(token);
    return true;
  }
}

export const CurrentMcpToken = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<McpAuthenticatedRequest>();
  if (!req.mcpToken) {
    throw new ElsyncError('MCP_TOKEN_MISSING', 'Токен доступа MCP отсутствует', undefined, {
      status: 401,
    });
  }
  return req.mcpToken;
});
