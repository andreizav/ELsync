import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

function isCaseInsensitiveFs(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32';
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Дедупликация элементов источника (§5.3):
 * `SHA-256(normalizedPathOrId + "|" + contentSha256 + "|" + sourceOrRunMarker)` в рамках `namespace`.
 * Запись создаётся со статусом `IN_PROGRESS`, финализируется как `DONE`; `FAILED` не блокирует повтор.
 */
@Injectable()
export class DedupService {
  constructor(private readonly prisma: PrismaService) {}

  async normalizeLocalPath(absPath: string): Promise<string> {
    let resolved: string;
    try {
      resolved = await realpath(absPath);
    } catch {
      resolved = path.resolve(absPath);
    }
    const nfc = resolved.normalize('NFC');
    return isCaseInsensitiveFs() ? nfc.toLowerCase() : nfc;
  }

  computeDedupKey(params: {
    normalizedPathOrId: string;
    contentSha256: string;
    routineId: string;
    nodeKey: string;
    runId: string;
    reprocess: boolean;
  }): string {
    const marker = params.reprocess ? params.runId : `${params.routineId}:${params.nodeKey}`;
    return sha256Hex(`${params.normalizedPathOrId}|${params.contentSha256}|${marker}`);
  }

  async isAlreadyProcessed(
    tenantId: string,
    namespace: string,
    dedupKey: string,
  ): Promise<boolean> {
    const existing = await this.prisma.dedupEntry.findUnique({
      where: { tenantId_namespace_dedupKey: { tenantId, namespace, dedupKey } },
      select: { status: true },
    });
    return existing !== null && existing.status !== 'FAILED';
  }

  async tryAcquire(
    tenantId: string,
    namespace: string,
    dedupKey: string,
    runId: string,
  ): Promise<boolean> {
    try {
      await this.prisma.dedupEntry.create({
        data: {
          tenantId,
          namespace,
          dedupKey,
          status: 'IN_PROGRESS',
          workflowRunId: runId,
        },
      });
      return true;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
        throw error;
      }
      const existing = await this.prisma.dedupEntry.findUnique({
        where: { tenantId_namespace_dedupKey: { tenantId, namespace, dedupKey } },
      });
      if (!existing) return false;
      if (existing.status === 'IN_PROGRESS' && existing.workflowRunId === runId) {
        return true;
      }
      if (existing.status === 'FAILED') {
        const { count } = await this.prisma.dedupEntry.updateMany({
          where: { id: existing.id, status: 'FAILED' },
          data: { status: 'IN_PROGRESS', workflowRunId: runId, finalizedAt: null },
        });
        return count > 0;
      }
      return false;
    }
  }

  async markDone(tenantId: string, namespace: string, dedupKey: string): Promise<void> {
    await this.prisma.dedupEntry.updateMany({
      where: { tenantId, namespace, dedupKey },
      data: { status: 'DONE', finalizedAt: new Date() },
    });
  }

  async markFailed(tenantId: string, namespace: string, dedupKey: string): Promise<void> {
    await this.prisma.dedupEntry.updateMany({
      where: { tenantId, namespace, dedupKey },
      data: { status: 'FAILED', finalizedAt: new Date() },
    });
  }
}
