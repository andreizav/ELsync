import { Inject, Injectable, Optional } from '@nestjs/common';
import { AgentPromptSchema } from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_OWNER_USER_ID } from '../database/seed-database.js';
import { RunsService } from '../engine/runs.service.js';
import type {
  McpPreviewRunInput,
  McpPreviewRunResult,
  McpPreviewRunner,
} from '../mcp/preview-runner.js';
import { PREVIEW_CONFIG, type PreviewModuleConfig } from './preview-build.js';
import { PreviewInstanceManager } from './preview-instance.manager.js';

const DEFAULT_RUN_TIMEOUT_MS = 60_000;
const RUN_POLL_INTERVAL_MS = 100;

const STOP_WAIT_STATUSES = new Set([
  'SUCCEEDED',
  'PARTIAL',
  'FAILED',
  'ABORTED',
  'PAUSED_ALERT',
  'AWAITING_CONFIRM',
]);

/**
 * Реализация `MCP_PREVIEW_RUNNER` для MCP-инструмента `run_preview` (§10.3, §10.5, T08b Phase 4):
 * запускает DEMO-прогон рутины в превью-очередь и ожидает завершения в пределах таймаута.
 */
@Injectable()
export class PreviewRunnerService implements McpPreviewRunner {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runs: RunsService,
    private readonly previewManager: PreviewInstanceManager,
    @Optional() @Inject(PREVIEW_CONFIG) private readonly config?: PreviewModuleConfig | null,
  ) {}

  async runPreview(input: McpPreviewRunInput): Promise<McpPreviewRunResult> {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: input.jobId, tenantId: input.tenantId },
      include: { worktree: { select: { workflowId: true, previewPort: true, status: true } } },
    });
    if (!job) {
      return {
        ok: false,
        code: 'AGENT_JOB_NOT_FOUND',
        message: 'Агентская задача не найдена',
      };
    }

    const hasActivePreview =
      this.previewManager.isActive(input.jobId) ||
      (job.worktree?.previewPort !== null &&
        job.worktree?.previewPort !== undefined &&
        ['CREATING', 'ACTIVE', 'TESTING', 'READY'].includes(job.worktree.status));

    if (!hasActivePreview) {
      return {
        ok: false,
        code: 'PREVIEW_NOT_RUNNING',
        message: 'Превью-инстанс для этой задачи не запущен',
      };
    }

    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.routineId ?? job.worktree?.workflowId ?? null;
    if (!routineId) {
      return {
        ok: false,
        code: 'JOB_HAS_NO_ROUTINE',
        message: 'У задачи нет привязанной рутины для запуска превью',
      };
    }

    const ownerUser = await this.prisma.user.findFirst({
      where: { tenantId: input.tenantId, isLocalOwner: true },
      select: { id: true },
    });

    const origin: RequestOrigin = {
      tenantId: input.tenantId,
      userId: ownerUser?.id ?? LOCAL_OWNER_USER_ID,
      sourceType: 'manual',
      triggeredAt: new Date().toISOString(),
    };

    const startedRun = await this.runs.startManualRun(origin, routineId, {
      target: 'PREVIEW',
      reprocess: input.reprocess ?? false,
    });

    const timeoutMs = this.resolveRunTimeoutMs();
    const deadline = Date.now() + timeoutMs;

    let latest = await this.prisma.workflowRun.findFirst({
      where: { id: startedRun.id, tenantId: input.tenantId },
    });

    while (latest && !STOP_WAIT_STATUSES.has(latest.status) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, RUN_POLL_INTERVAL_MS));
      latest = await this.prisma.workflowRun.findFirst({
        where: { id: startedRun.id, tenantId: input.tenantId },
      });
    }

    if (!latest) {
      return {
        ok: false,
        code: 'RUN_NOT_FOUND',
        message: 'Запуск превью не найден',
        runId: startedRun.id,
      };
    }

    const progress = {
      itemsTotal: latest.itemsTotal,
      itemsDone: latest.itemsDone,
      itemsFailed: latest.itemsFailed,
      itemsSkipped: latest.itemsSkipped,
    };

    if (!STOP_WAIT_STATUSES.has(latest.status)) {
      return {
        ok: false,
        code: 'PREVIEW_RUN_TIMEOUT',
        message: `Превью-прогон не завершился за ${timeoutMs} мс (текущий статус: ${latest.status})`,
        runId: latest.id,
        status: latest.status,
        progress,
      };
    }

    const failedSteps = await this.prisma.workflowRunStep.findMany({
      where: { workflowRunId: latest.id, tenantId: input.tenantId, status: 'FAILED' },
      select: { nodeKey: true, error: true },
      take: 10,
    });

    const errorPayload = latest.error ?? (failedSteps.length > 0 ? { failedSteps } : undefined);

    return {
      ok: latest.status === 'SUCCEEDED',
      runId: latest.id,
      status: latest.status,
      progress,
      ...(errorPayload !== undefined && { error: errorPayload }),
      ...(latest.status !== 'SUCCEEDED' && {
        code: `PREVIEW_RUN_${latest.status}`,
        message: `Превью-прогон завершился со статусом ${latest.status}`,
      }),
    };
  }

  private resolveRunTimeoutMs(): number {
    if (
      this.config?.runTimeoutMs !== undefined &&
      Number.isFinite(this.config.runTimeoutMs) &&
      this.config.runTimeoutMs > 0
    ) {
      return Math.floor(this.config.runTimeoutMs);
    }
    const raw = process.env['PREVIEW_RUN_TIMEOUT_MS']?.trim();
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    }
    return DEFAULT_RUN_TIMEOUT_MS;
  }
}
