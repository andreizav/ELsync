import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

export const MAIN_STATE_SCOPE = 'main';

export function previewStateScope(jobId: string): string {
  return `preview:${jobId}`;
}

/**
 * Персистентное состояние узла (§6.1 #3): привязано к `(routineId, nodeKey, scope)`.
 * Превью пишет только в `preview:<jobId>` с copy-on-read из `main`.
 */
@Injectable()
export class ElementStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(
    tenantId: string,
    routineId: string,
    nodeKey: string,
    key: string,
    scope: string = MAIN_STATE_SCOPE,
  ): Promise<unknown> {
    const direct = await this.prisma.nodeState.findFirst({
      where: { tenantId, workflowId: routineId, nodeKey, scope, key },
      select: { value: true },
    });
    if (direct) return direct.value;

    if (scope !== MAIN_STATE_SCOPE) {
      const fromMain = await this.prisma.nodeState.findFirst({
        where: { tenantId, workflowId: routineId, nodeKey, scope: MAIN_STATE_SCOPE, key },
        select: { value: true },
      });
      if (fromMain) {
        // copy-on-read для превью: изолированная копия, основное состояние не трогается.
        const val =
          fromMain.value === null ? Prisma.JsonNull : (fromMain.value as Prisma.InputJsonValue);
        await this.set(tenantId, routineId, nodeKey, key, val, scope);
        return fromMain.value;
      }
    }
    return undefined;
  }

  async set(
    tenantId: string,
    routineId: string,
    nodeKey: string,
    key: string,
    value: Prisma.InputJsonValue | typeof Prisma.JsonNull,
    scope: string = MAIN_STATE_SCOPE,
  ): Promise<void> {
    await this.prisma.nodeState.upsert({
      where: { workflowId_nodeKey_scope_key: { workflowId: routineId, nodeKey, scope, key } },
      create: { tenantId, workflowId: routineId, nodeKey, scope, key, value },
      update: { tenantId, value },
    });
  }

  async clearPreviewScope(tenantId: string, routineId: string, jobId: string): Promise<void> {
    await this.prisma.nodeState.deleteMany({
      where: { tenantId, workflowId: routineId, scope: previewStateScope(jobId) },
    });
  }

  async resetMainForNode(
    tenantId: string,
    routineId: string,
    nodeKey: string,
    reason: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const { count } = await tx.nodeState.deleteMany({
      where: { tenantId, workflowId: routineId, nodeKey, scope: MAIN_STATE_SCOPE },
    });
    if (count > 0) {
      await this.audit.record(
        {
          tenantId,
          actor: {},
          action: 'element_state.reset',
          target: `routine:${routineId}:node:${nodeKey}`,
          details: { deletedKeys: count, reason },
        },
        tx,
      );
    }
  }
}
