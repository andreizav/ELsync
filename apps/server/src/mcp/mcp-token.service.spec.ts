import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { McpTokenService, hashMcpToken } from './mcp-token.service.js';

describe('McpTokenService', () => {
  it('выпускает JOB токен, сохраняет только SHA-256 хэш, проверяет и отзывает', async () => {
    const stored: Array<Record<string, unknown>> = [];
    const prisma = {
      mcpAccessToken: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: '01937a5e-0001-7000-8000-000000000001',
            createdByUserId: null,
            createdAt: new Date('2026-11-29T10:00:00.000Z'),
            revokedAt: null,
            lastUsedAt: null,
            ...data,
          };
          stored.push(row);
          return row;
        }),
        findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => {
          return stored.find((r) => r['tokenHash'] === where.tokenHash) ?? null;
        }),
        update: vi.fn(
          async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const row = stored.find((r) => r['id'] === where.id);
            if (row) Object.assign(row, data);
            return row;
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { tenantId: string; jobId?: string; revokedAt: null };
            data: Record<string, unknown>;
          }) => {
            let count = 0;
            for (const row of stored) {
              if (
                row['tenantId'] === where.tenantId &&
                (where.jobId === undefined || row['jobId'] === where.jobId) &&
                row['revokedAt'] === null
              ) {
                Object.assign(row, data);
                count++;
              }
            }
            return { count };
          },
        ),
      },
    } as unknown as PrismaService;

    const svc = new McpTokenService(prisma);
    const issued = await svc.issueJobToken('owner', '01937a5e-0002-7000-8000-000000000002');
    expect(issued.token.startsWith('elsync_job_')).toBe(true);
    expect(issued.record.last4).toBe(issued.token.slice(-4));
    expect(stored[0]?.['tokenHash']).toBe(hashMcpToken(issued.token));
    expect(stored[0]?.['tokenHash']).not.toBe(issued.token);

    const verified = await svc.verifyToken(issued.token);
    expect(verified).toMatchObject({
      tenantId: 'owner',
      kind: 'JOB',
      jobId: '01937a5e-0002-7000-8000-000000000002',
    });
    expect(stored[0]?.['lastUsedAt']).toBeInstanceOf(Date);

    expect(await svc.verifyToken('wrong-token')).toBeNull();
    await expect(svc.verifyOrThrow('wrong-token')).rejects.toThrow();

    const revokedCount = await svc.revokeJobTokens('owner', '01937a5e-0002-7000-8000-000000000002');
    expect(revokedCount).toBe(1);
    expect(await svc.verifyToken(issued.token)).toBeNull();
  });

  it('отклоняет просроченный токен', async () => {
    const token = 'elsync_job_expired_sample';
    const prisma = {
      mcpAccessToken: {
        findUnique: vi.fn(async () => ({
          id: 't1',
          tenantId: 'owner',
          kind: 'JOB',
          tokenHash: hashMcpToken(token),
          last4: 'mple',
          jobId: 'j1',
          elementKeys: [],
          label: null,
          createdByUserId: null,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() - 1_000),
          revokedAt: null,
          lastUsedAt: null,
        })),
        update: vi.fn(),
      },
    } as unknown as PrismaService;

    const svc = new McpTokenService(prisma);
    expect(await svc.verifyToken(token)).toBeNull();
  });

  it('выпускает ELEMENT токен, перечисляет без plaintext/хэша и отзывает с AuditLog', async () => {
    const stored: Array<Record<string, unknown>> = [];
    const auditRecords: Array<Record<string, unknown>> = [];

    const txClient = {
      mcpAccessToken: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: '01937a5e-0003-7000-8000-000000000003',
            createdAt: new Date('2026-11-29T10:00:00.000Z'),
            revokedAt: null,
            lastUsedAt: null,
            ...data,
          };
          stored.push(row);
          return row;
        }),
        findFirst: vi.fn(async ({ where }: { where: { id: string; tenantId: string } }) => {
          return (
            stored.find((r) => r['id'] === where.id && r['tenantId'] === where.tenantId) ?? null
          );
        }),
        update: vi.fn(
          async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const row = stored.find((r) => r['id'] === where.id);
            if (row) Object.assign(row, data);
            return row;
          },
        ),
      },
    };

    const prisma = {
      mcpAccessToken: {
        ...txClient.mcpAccessToken,
        findMany: vi.fn(async ({ where }: { where: { tenantId: string; kind?: string } }) => {
          return stored.filter(
            (r) =>
              r['tenantId'] === where.tenantId &&
              (where.kind === undefined || r['kind'] === where.kind),
          );
        }),
        findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => {
          return stored.find((r) => r['tokenHash'] === where.tokenHash) ?? null;
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
    } as unknown as PrismaService;

    const audit = {
      record: vi.fn(async (entry: Record<string, unknown>) => {
        auditRecords.push(entry);
      }),
    } as unknown as AuditService;

    const svc = new McpTokenService(prisma, audit);
    const created = await svc.issueElementToken(
      'owner',
      {
        label: 'Claude Desktop',
        elementKeys: ['image.grayscale', 'image.grayscale'],
      },
      { userId: '00000000-0000-4000-8000-000000000001' },
    );

    expect(created.token.startsWith('elsync_mcp_')).toBe(true);
    expect(created.meta.kind).toBe('ELEMENT');
    // V2-ключ нормализуется в V3 (`NODE_KEY_ALIASES`).
    expect(created.meta.elementKeys).toEqual(['image.grayscale.action']);
    expect(created.meta.last4).toBe(created.token.slice(-4));
    expect(auditRecords).toHaveLength(1);
    expect(auditRecords[0]?.['action']).toBe('mcp_token.create');

    const verified = await svc.verifyOrThrow(created.token);
    expect(verified.kind).toBe('ELEMENT');
    expect(verified.elementKeys).toEqual(['image.grayscale.action']);
    expect(verified.createdByUserId).toBe('00000000-0000-4000-8000-000000000001');

    const listed = await svc.listTokens('owner', 'ELEMENT');
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.token);
    expect(listed[0]?.last4).toBe(created.token.slice(-4));

    await svc.revokeToken('owner', created.meta.id, {
      userId: '00000000-0000-4000-8000-000000000001',
    });
    expect(auditRecords).toHaveLength(2);
    expect(auditRecords[1]?.['action']).toBe('mcp_token.revoke');
    expect(await svc.verifyToken(created.token)).toBeNull();

    await expect(
      svc.revokeToken('owner', '01937a5e-9999-7000-8000-000000000000', { userId: 'u1' }),
    ).rejects.toMatchObject({ code: 'MCP_TOKEN_NOT_FOUND' });
  });
});
