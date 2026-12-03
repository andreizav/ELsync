import { createHash, randomBytes } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import {
  ElementKeySchema,
  type CreateMcpAccessTokenResponse,
  type McpAccessTokenView,
  type McpTokenKind,
  mcpTokenKindFromV3,
  mcpTokenKindToV3,
  canonicalNodeKey,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { McpAccessToken as McpAccessTokenRow } from '../generated/prisma/client.js';

export interface VerifiedMcpToken {
  id: string;
  tenantId: string;
  kind: McpTokenKind;
  jobId: string | null;
  elementKeys: string[];
  label: string | null;
  last4: string | null;
  createdByUserId: string | null;
}

const DEFAULT_JOB_TOKEN_TTL_MS = 4 * 3_600_000;

export function hashMcpToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

export function generateMcpPlaintextToken(prefix: 'elsync_job_' | 'elsync_mcp_'): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

export function toMcpAccessTokenView(row: McpAccessTokenRow): McpAccessTokenView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    kind: mcpTokenKindFromV3(row.kind),
    label: row.label,
    last4: row.last4,
    jobId: row.jobId,
    elementKeys: row.nodeKeys.map(canonicalNodeKey),
    namespace: row.namespace,
    scopes: row.scopes,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

/**
 * Управление токенами доступа к MCP-шлюзу (`mcp_access_tokens`, §10.3).
 * Хранит только SHA-256 хэш и `last4`; plaintext возвращается только при выпуске.
 */
@Injectable()
export class McpTokenService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async issueJobToken(
    tenantId: string,
    jobId: string,
    options: { expiresInMs?: number; label?: string; createdByUserId?: string } = {},
  ): Promise<{ token: string; record: McpAccessTokenView }> {
    const token = generateMcpPlaintextToken('elsync_job_');
    const tokenHash = hashMcpToken(token);
    const last4 = token.slice(-4);
    const expiresAt = new Date(Date.now() + (options.expiresInMs ?? DEFAULT_JOB_TOKEN_TTL_MS));

    const row = await this.prisma.mcpAccessToken.create({
      data: {
        tenantId,
        kind: 'JOB',
        tokenHash,
        last4,
        jobId,
        nodeKeys: [],
        label: options.label ?? `job:${jobId}`,
        createdByUserId: options.createdByUserId ?? null,
        expiresAt,
      },
    });

    return { token, record: toMcpAccessTokenView(row) };
  }

  async issueElementToken(
    tenantId: string,
    input: {
      label: string;
      elementKeys: readonly string[];
      expiresAt?: Date | null;
    },
    actor: AuditActor,
  ): Promise<CreateMcpAccessTokenResponse> {
    const uniqueKeys = [
      ...new Set(input.elementKeys.map((k) => canonicalNodeKey(ElementKeySchema.parse(k)))),
    ];
    if (uniqueKeys.length === 0) {
      throw new ElsyncError(
        'MCP_TOKEN_INVALID_INPUT',
        'Токен элемента должен включать хотя бы один elementKey',
        undefined,
        { status: 400 },
      );
    }

    const token = generateMcpPlaintextToken('elsync_mcp_');
    const tokenHash = hashMcpToken(token);
    const last4 = token.slice(-4);
    const expiresAt = input.expiresAt ?? null;

    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.mcpAccessToken.create({
        data: {
          tenantId,
          kind: 'NODE',
          tokenHash,
          last4,
          jobId: null,
          nodeKeys: uniqueKeys,
          label: input.label,
          createdByUserId: actor.userId ?? null,
          expiresAt,
        },
      });
      await this.audit?.record(
        {
          tenantId,
          actor,
          action: 'mcp_token.create',
          target: `mcp_token:${created.id}`,
          details: {
            kind: 'ELEMENT',
            label: input.label,
            elementKeys: uniqueKeys,
            last4,
            expiresAt: expiresAt?.toISOString() ?? null,
          },
        },
        tx,
      );
      return created;
    });

    return { token, meta: toMcpAccessTokenView(row) };
  }

  async listTokens(tenantId: string, kind?: McpTokenKind): Promise<McpAccessTokenView[]> {
    const rows = await this.prisma.mcpAccessToken.findMany({
      where: {
        tenantId,
        ...(kind !== undefined && { kind: mcpTokenKindToV3(kind) }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toMcpAccessTokenView);
  }

  async verifyToken(plaintextToken: string): Promise<VerifiedMcpToken | null> {
    const trimmed = plaintextToken.trim();
    if (!trimmed) return null;

    const tokenHash = hashMcpToken(trimmed);
    const row = await this.prisma.mcpAccessToken.findUnique({ where: { tokenHash } });
    if (!row) return null;
    if (row.revokedAt !== null) return null;
    if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) return null;
    if (row.kind === 'JOB' && !row.jobId) return null;

    await this.prisma.mcpAccessToken.update({
      where: { id: row.id },
      data: { lastUsedAt: new Date() },
    });

    return {
      id: row.id,
      tenantId: row.tenantId,
      kind: mcpTokenKindFromV3(row.kind),
      jobId: row.jobId,
      elementKeys: row.nodeKeys.map(canonicalNodeKey),
      label: row.label,
      last4: row.last4,
      createdByUserId: row.createdByUserId,
    };
  }

  async verifyOrThrow(plaintextToken: string): Promise<VerifiedMcpToken> {
    const verified = await this.verifyToken(plaintextToken);
    if (!verified) {
      throw new ElsyncError(
        'MCP_TOKEN_INVALID',
        'Недействительный, истёкший или отозванный токен MCP',
        undefined,
        { status: 401 },
      );
    }
    return verified;
  }

  async revokeJobTokens(tenantId: string, jobId: string): Promise<number> {
    const res = await this.prisma.mcpAccessToken.updateMany({
      where: { tenantId, jobId, kind: 'JOB', revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count;
  }

  async revokeTokenById(tenantId: string, tokenId: string): Promise<boolean> {
    const res = await this.prisma.mcpAccessToken.updateMany({
      where: { id: tokenId, tenantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count > 0;
  }

  async revokeToken(tenantId: string, tokenId: string, actor: AuditActor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.mcpAccessToken.findFirst({
        where: { id: tokenId, tenantId },
      });
      if (!existing) {
        throw new ElsyncError(
          'MCP_TOKEN_NOT_FOUND',
          'Токен MCP не найден',
          { id: tokenId },
          { status: 404 },
        );
      }
      if (existing.revokedAt === null) {
        await tx.mcpAccessToken.update({
          where: { id: existing.id },
          data: { revokedAt: new Date() },
        });
      }
      await this.audit?.record(
        {
          tenantId,
          actor,
          action: 'mcp_token.revoke',
          target: `mcp_token:${existing.id}`,
          details: {
            kind: existing.kind,
            label: existing.label,
            last4: existing.last4,
            alreadyRevoked: existing.revokedAt !== null,
          },
        },
        tx,
      );
    });
  }
}
