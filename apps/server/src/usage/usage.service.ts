import { Injectable } from '@nestjs/common';
import {
  ModelPurposeSchema,
  ModelRefSchema,
  type ModelPriceView,
  type ModelProfile,
  type ModelRef,
  type ProviderType,
  type PutModelPriceRequest,
  type PutModelProfileRequest,
  type UsageBucket,
  type UsageSummaryQuery,
  type UsageSummaryResponse,
} from '@elsync/shared';
import { z } from 'zod';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { LlmGatewayService } from './llm-gateway.service.js';

export interface RecordReportedUsageInput {
  tenantId: string;
  provider: ProviderType;
  modelId: string;
  source: string;
  routineId?: string | null;
  runId?: string | null;
  agentJobId?: string | null;
  agentInstructionId?: string | null;
  tier?: 1 | 2 | 3 | null;
  nodeKey?: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd: number | null;
  costSource: 'reported' | 'unknown';
}

@Injectable()
export class UsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly llmGateway: LlmGatewayService,
    private readonly realtime: RealtimeService,
  ) {}

  async listModelProfiles(tenantId: string): Promise<ModelProfile[]> {
    const rows = await this.prisma.modelProfile.findMany({
      where: { tenantId },
      orderBy: { purpose: 'asc' },
    });
    return rows.map((row) => ({
      purpose: ModelPurposeSchema.parse(row.purpose),
      primary: ModelRefSchema.nullable().parse(row.primary),
      fallbacks: z.array(ModelRefSchema).parse(row.fallbacks),
    }));
  }

  async putModelProfile(
    tenantId: string,
    purposeRaw: string,
    body: PutModelProfileRequest,
    actor: AuditActor,
  ): Promise<ModelProfile> {
    const purpose = ModelPurposeSchema.parse(purposeRaw);
    const refs: ModelRef[] = [...(body.primary ? [body.primary] : []), ...body.fallbacks];

    const modelsByProvider = new Map<string, Set<string>>();
    for (const ref of refs) {
      let allowed = modelsByProvider.get(ref.providerId);
      if (!allowed) {
        const list = await this.llmGateway.listProviderModels(tenantId, ref.providerId);
        allowed = new Set(list.map((m) => m.id));
        modelsByProvider.set(ref.providerId, allowed);
      }
      if (!allowed.has(ref.modelId)) {
        throw new ElsyncError(
          'MODEL_NOT_IN_PROVIDER_LIST',
          `Модель "${ref.modelId}" отсутствует в списке моделей провайдера ${ref.providerId}`,
          { providerId: ref.providerId, modelId: ref.modelId },
          { status: 400 },
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.modelProfile.upsert({
        where: { tenantId_purpose: { tenantId, purpose } },
        create: {
          tenantId,
          purpose,
          primary: (body.primary ?? null) as Prisma.InputJsonValue,
          fallbacks: body.fallbacks as unknown as Prisma.InputJsonValue,
        },
        update: {
          primary: (body.primary ?? null) as Prisma.InputJsonValue,
          fallbacks: body.fallbacks as unknown as Prisma.InputJsonValue,
        },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'model_profile.update',
          target: `model_profile:${purpose}`,
          details: {
            purpose,
            primary: body.primary,
            fallbackCount: body.fallbacks.length,
          },
        },
        tx,
      );
      return row;
    });

    return {
      purpose: ModelPurposeSchema.parse(updated.purpose),
      primary: ModelRefSchema.nullable().parse(updated.primary),
      fallbacks: z.array(ModelRefSchema).parse(updated.fallbacks),
    };
  }

  async listModelPrices(): Promise<ModelPriceView[]> {
    const rows = await this.prisma.modelPrice.findMany({
      orderBy: [{ provider: 'asc' }, { modelId: 'asc' }, { validFrom: 'desc' }],
    });
    return rows.map(toPriceView);
  }

  async putModelPrice(
    tenantId: string,
    provider: ProviderType,
    modelId: string,
    body: PutModelPriceRequest,
    actor: AuditActor,
  ): Promise<ModelPriceView> {
    const validFrom = new Date();
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.modelPrice.create({
        data: {
          provider,
          modelId,
          inputPerMTok: body.inputPerMTok,
          outputPerMTok: body.outputPerMTok,
          cacheReadPerMTok: body.cacheReadPerMTok ?? null,
          cacheWritePerMTok: body.cacheWritePerMTok ?? null,
          validFrom,
        },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'model_price.put',
          target: `model_price:${provider}:${modelId}`,
          details: { provider, modelId, validFrom: validFrom.toISOString() },
        },
        tx,
      );
      return created;
    });
    return toPriceView(row);
  }

  async getUsageSummary(tenantId: string, query: UsageSummaryQuery): Promise<UsageSummaryResponse> {
    const rows = await this.prisma.tokenUsage.findMany({
      where: {
        tenantId,
        ...(query.from || query.to
          ? {
              at: {
                ...(query.from && { gte: new Date(query.from) }),
                ...(query.to && { lte: new Date(query.to) }),
              },
            }
          : {}),
      },
      orderBy: { at: 'asc' },
    });

    interface Acc {
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      knownCostSum: number;
      knownCostCalls: number;
      unknownCostCalls: number;
    }

    const emptyAcc = (): Acc => ({
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      knownCostSum: 0,
      knownCostCalls: 0,
      unknownCostCalls: 0,
    });

    const total = emptyAcc();
    const byKey = new Map<string, Acc>();

    for (const row of rows) {
      let bucketKey: string;
      switch (query.groupBy) {
        case 'provider':
          bucketKey = row.provider;
          break;
        case 'model':
          bucketKey = `${row.provider}:${row.modelId}`;
          break;
        case 'routine':
          bucketKey = row.workflowId ?? 'unassigned';
          break;
        case 'day':
          bucketKey = row.at.toISOString().slice(0, 10);
          break;
      }

      const bucket = byKey.get(bucketKey) ?? emptyAcc();
      byKey.set(bucketKey, bucket);

      for (const acc of [total, bucket]) {
        acc.calls++;
        acc.inputTokens += row.inputTokens;
        acc.outputTokens += row.outputTokens;
        acc.cacheReadTokens += row.cacheReadTokens;
        acc.cacheWriteTokens += row.cacheWriteTokens;
        if (row.costUsd !== null) {
          acc.knownCostSum += Number(row.costUsd);
          acc.knownCostCalls++;
        } else {
          acc.unknownCostCalls++;
        }
      }
    }

    const buckets: UsageBucket[] = [...byKey.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, acc]) => ({
        key,
        calls: acc.calls,
        inputTokens: acc.inputTokens,
        outputTokens: acc.outputTokens,
        cacheReadTokens: acc.cacheReadTokens,
        cacheWriteTokens: acc.cacheWriteTokens,
        costUsd: acc.knownCostCalls > 0 ? Number(acc.knownCostSum.toFixed(8)) : null,
        unknownCostCalls: acc.unknownCostCalls,
      }));

    return {
      groupBy: query.groupBy,
      totalInputTokens: total.inputTokens,
      totalOutputTokens: total.outputTokens,
      totalCacheReadTokens: total.cacheReadTokens,
      totalCacheWriteTokens: total.cacheWriteTokens,
      totalCostUsd: total.knownCostCalls > 0 ? Number(total.knownCostSum.toFixed(8)) : null,
      unknownCostCalls: total.unknownCostCalls,
      buckets,
    };
  }

  /**
   * Фиксирует токены и стоимость из CLI (`costSource = 'reported'`, §11.3) и шлёт `usage.updated`.
   */
  async recordReportedUsage(input: RecordReportedUsageInput): Promise<{ id: string }> {
    const cacheReadTokens = Math.max(0, Math.trunc(input.cacheReadTokens ?? 0));
    const cacheWriteTokens = Math.max(0, Math.trunc(input.cacheWriteTokens ?? 0));
    const inputTokens = Math.max(0, Math.trunc(input.inputTokens));
    const outputTokens = Math.max(0, Math.trunc(input.outputTokens));

    const row = await this.prisma.tokenUsage.create({
      data: {
        tenantId: input.tenantId,
        provider: input.provider,
        modelId: input.modelId,
        source: input.source,
        workflowId: input.routineId ?? null,
        workflowRunId: input.runId ?? null,
        agentJobId: input.agentJobId ?? null,
        agentInstructionId: input.agentInstructionId ?? null,
        tier: input.tier ?? null,
        nodeKey: input.nodeKey ?? null,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        costUsd: input.costUsd,
        costSource: input.costSource,
      },
      select: { id: true },
    });

    this.realtime.publish(input.tenantId, 'usage.updated', {
      provider: input.provider,
      modelId: input.modelId,
      inputTokens,
      outputTokens,
      costUsd: input.costUsd,
    });

    return row;
  }
}

function toPriceView(row: {
  id: string;
  provider: ProviderType;
  modelId: string;
  inputPerMTok: Prisma.Decimal;
  outputPerMTok: Prisma.Decimal;
  cacheReadPerMTok: Prisma.Decimal | null;
  cacheWritePerMTok: Prisma.Decimal | null;
  validFrom: Date;
}): ModelPriceView {
  return {
    id: row.id,
    provider: row.provider,
    modelId: row.modelId,
    inputPerMTok: Number(row.inputPerMTok),
    outputPerMTok: Number(row.outputPerMTok),
    cacheReadPerMTok: row.cacheReadPerMTok !== null ? Number(row.cacheReadPerMTok) : null,
    cacheWritePerMTok: row.cacheWritePerMTok !== null ? Number(row.cacheWritePerMTok) : null,
    validFrom: row.validFrom.toISOString(),
  };
}
