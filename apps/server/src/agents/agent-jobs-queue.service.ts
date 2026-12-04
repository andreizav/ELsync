import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  AgentPromptSchema,
  ModelRefSchema,
  type AgentJobKind,
  type AgentJobKindV3,
  type AgentJobStatus,
  type AgentMessage,
} from '@elsync/shared';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { toChatMessageDto } from '../chat/chat-mapper.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { McpTokenService } from '../mcp/mcp-token.service.js';
import { MemoryService } from '../memory/memory.service.js';
import { isPreviewMode } from '../preview/preview-build.js';
import { PreviewInstanceManager } from '../preview/preview-instance.manager.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { isMainRole } from '../app/process-role.js';
import { RedisService } from '../redis/redis.service.js';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { WorktreeService } from '../worktrees/worktree.service.js';
import { CliAgentRunner, type CliRunOutcome } from './cli-agent-runner.service.js';
import { isAgyBinary } from './cli-agents.service.js';
import {
  buildAgentSystemPrompt,
  buildAgyCliArgs,
  buildAgyWorkspaceMcpConfig,
  buildClaudeCliArgs,
  buildGeminiCliArgs,
  buildGeminiPolicyToml,
  buildGeminiWorkspaceSettings,
} from './cli-args.builder.js';

export const AGENT_JOBS_QUEUE_NAME = 'agent-jobs';

export interface AgentQueueJobData {
  jobId: string;
  tenantId: string;
  mode: 'initial' | 'resume';
  promptText: string;
  nodeId?: string;
}

export interface AgentJobLifecycleHooks {
  findInstructionIdForJob(tenantId: string, jobId: string): Promise<string | null>;
  onJobProgress(tenantId: string, jobId: string): Promise<void>;
  onJobFinished(
    tenantId: string,
    jobId: string,
    outcome: {
      ok: boolean;
      previewUrl?: string | undefined;
      summary?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<boolean>;
}

/**
 * Очередь BullMQ `agent-jobs` (§4.1, §10.1, T08b):
 * подготовка `.elsync/mcp.json` и `.elsync/job.json`, выпуск JOB-токена MCP,
 * запуск `CliAgentRunner`, отзыв токена в `finally` и публикация событий `agent.job.status`.
 */
@Injectable()
export class AgentJobsQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentJobsQueueService.name);
  private readonly mainRole = isMainRole();
  private readonly prefix = process.env['BULLMQ_PREFIX']?.trim() || 'elsync';
  private readonly concurrency = Math.max(
    1,
    Number(process.env['AGENT_JOBS_CONCURRENCY'] ?? 2) || 2,
  );
  private queue: Queue<AgentQueueJobData> | null = null;
  private worker: Worker<AgentQueueJobData> | null = null;
  private queueConn: Redis | null = null;
  private workerConn: Redis | null = null;
  private readonly activeJobs = new Set<string>();
  private lifecycleHooks: AgentJobLifecycleHooks | null = null;
  private readonly chatWorkListeners: Array<(tenantId: string, threadId: string) => void> = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly worktrees: WorktreeService,
    private readonly mcpTokens: McpTokenService,
    private readonly runner: CliAgentRunner,
    private readonly memory: MemoryService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly preview?: PreviewInstanceManager,
  ) {}

  async onModuleInit(): Promise<void> {
    // agent_worktree потребляется в main (репозиторий, lock:git, превью-прокси — §2.1).
    if (isPreviewMode() || !this.redis.isConfigured || !this.mainRole) return;
    const qConn = this.redis.createConnection();
    const wConn = this.redis.createConnection();
    if (!qConn || !wConn) return;
    this.queueConn = qConn;
    this.workerConn = wConn;

    await Promise.all([qConn.connect(), wConn.connect()]);

    this.queue = new Queue<AgentQueueJobData>(AGENT_JOBS_QUEUE_NAME, {
      connection: qConn,
      prefix: this.prefix,
      defaultJobOptions: {
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    });

    this.worker = new Worker<AgentQueueJobData>(
      AGENT_JOBS_QUEUE_NAME,
      async (job: Job<AgentQueueJobData>) => {
        await this.processJob(job.data);
      },
      {
        connection: wConn,
        prefix: this.prefix,
        concurrency: this.concurrency,
      },
    );

    this.worker.on('error', (error) => {
      this.logger.warn(`BullMQ agent-jobs worker error: ${describeError(error)}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close().catch(() => {});
      this.worker = null;
    }
    if (this.queue) {
      await this.queue.close().catch(() => {});
      this.queue = null;
    }
    if (this.workerConn) {
      this.workerConn.disconnect(false);
      this.workerConn = null;
    }
    if (this.queueConn) {
      this.queueConn.disconnect(false);
      this.queueConn = null;
    }
  }

  isJobActive(jobId: string): boolean {
    return this.activeJobs.has(jobId);
  }

  registerLifecycleHooks(hooks: AgentJobLifecycleHooks): void {
    this.lifecycleHooks = hooks;
  }

  onChatWorkThreadUpdated(listener: (tenantId: string, threadId: string) => void): void {
    this.chatWorkListeners.push(listener);
  }

  private notifyChatWorkThread(tenantId: string, threadId: string | undefined): void {
    if (!threadId) return;
    for (const listener of this.chatWorkListeners) {
      listener(tenantId, threadId);
    }
  }

  async enqueue(data: AgentQueueJobData): Promise<void> {
    if (!this.queue || !this.redis.isConfigured) {
      throw new ElsyncError(
        'QUEUE_UNAVAILABLE',
        'Очередь BullMQ agent-jobs недоступна (REDIS_URL не настроен)',
        undefined,
        { status: 503 },
      );
    }

    await this.queue.add('run-agent-job', data, {
      jobId: `agent-job-${data.jobId}-${Date.now()}`,
    });
  }

  private async processJob(data: AgentQueueJobData): Promise<void> {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: data.jobId, tenantId: data.tenantId },
      include: { worktree: true, cliAgent: true },
    });
    if (!job || job.status === 'DISCARDED' || job.status === 'PUBLISHED') return;
    if (!job.worktree) {
      await this.markFailed(
        data.tenantId,
        data.jobId,
        null,
        'WORKTREE_NOT_FOUND',
        'У задачи отсутствует worktree',
      );
      return;
    }

    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.workflowId ?? prompt.routineId ?? job.worktree.workflowId;
    const nodeKey = data.nodeId ?? job.nodeKey ?? prompt.nodeId ?? null;

    this.activeJobs.add(data.jobId);
    let tokenIssued = false;

    try {
      await this.setStatus(data.tenantId, data.jobId, routineId, 'PREPARING');
      await this.lifecycleHooks?.onJobProgress(data.tenantId, data.jobId).catch(() => {});
      if (prompt.kind === 'CHAT_WORK') {
        this.notifyChatWorkThread(data.tenantId, prompt.chatThreadId);
        if (data.mode === 'initial') {
          const deps = await this.worktrees.ensureWorktreeDependencies(job.worktree.path);
          if (deps && !deps.ok) {
            this.logger.warn(
              `CHAT_WORK ${job.id}: pnpm install в worktree не прошёл: ${deps.message ?? ''}`,
            );
          }
        }
      }

      await this.worktrees.ensureWorktreeGitExclude(job.worktree.path, '.elsync/');

      const repoDir = path.resolve(process.env['ELSYNC_REPO_DIR']?.trim() || process.cwd());
      const mcpBinPath =
        process.env['ELSYNC_MCP_BIN']?.trim() ||
        path.join(repoDir, 'apps', 'server', 'dist', 'mcp', 'stdio', 'main.js');
      const apiUrl =
        process.env['ELSYNC_API_URL']?.trim() ||
        `http://127.0.0.1:${process.env['PORT']?.trim() || '3000'}`;

      const { token: jobToken } = await this.mcpTokens.issueJobToken(data.tenantId, data.jobId);
      tokenIssued = true;

      const elsyncDir = path.join(job.worktree.path, '.elsync');
      await mkdir(elsyncDir, { recursive: true });

      const jobJsonPath = path.join(elsyncDir, 'job.json');
      const mcpJsonPath = path.join(elsyncDir, 'mcp.json');

      await writeFile(
        jobJsonPath,
        JSON.stringify(
          {
            jobId: job.id,
            tenantId: job.tenantId,
            kind: prompt.kind,
            mode: data.mode,
            routineId: routineId ?? null,
            nodeKey,
            branch: job.worktree.branch,
            baseCommit: job.worktree.baseCommit,
            apiUrl,
            prompt,
          },
          null,
          2,
        ),
        'utf8',
      );

      await writeFile(
        mcpJsonPath,
        JSON.stringify(
          {
            mcpServers: {
              elsync: {
                type: 'stdio',
                command: 'node',
                args: [mcpBinPath],
                env: {
                  ELSYNC_API_URL: apiUrl,
                  ELSYNC_JOB_TOKEN: jobToken,
                },
              },
            },
          },
          null,
          2,
        ),
        { encoding: 'utf8', mode: 0o600 },
      );

      const isGemini = job.cliAgent.type === 'GEMINI_CLI';
      // V3-11c: локальная модель, выбранная в пульте, — Claude CLI на LM Studio / Ollama.
      const localOverride =
        !isGemini && prompt.model.localProviderId && prompt.model.modelId
          ? { providerId: prompt.model.localProviderId, modelId: prompt.model.modelId }
          : null;
      // Профиль `routine_build` определяет явную модель Claude (§10.2, §11.2); пустой → без
      // `--model`. Gemini CLI берёт только явно выбранную модель Gemini (профиль — про Claude).
      const explicitModelId = isGemini
        ? (prompt.model.modelId?.trim() ?? null)
        : await this.resolveRoutineBuildModel(data.tenantId, prompt.model.modelId);

      const experienceHits = await this.fetchExperienceHits(data.tenantId, data.promptText);
      const systemPrompt = buildAgentSystemPrompt({
        jobId: job.id,
        kind: prompt.kind,
        routineId,
        nodeKey,
        experienceHits,
      });

      let cliArgs: string[];
      if (isGemini && isAgyBinary(job.cliAgent.binPath)) {
        // Antigravity CLI (`agy`): MCP-шлюз в `.agents/mcp_config.json` (вне git через exclude),
        // политика инструментов — сессионный `--settings`.
        await this.worktrees.ensureWorktreeGitExclude(job.worktree.path, '.agents/mcp_config.json');
        const agentsDir = path.join(job.worktree.path, '.agents');
        await mkdir(agentsDir, { recursive: true });
        await writeFile(
          path.join(agentsDir, 'mcp_config.json'),
          buildAgyWorkspaceMcpConfig({ mcpBinPath, apiUrl, jobToken }),
          { encoding: 'utf8', mode: 0o600 },
        );
        cliArgs = buildAgyCliArgs({
          prompt: data.promptText,
          systemPrompt,
          cwd: job.worktree.path,
          kind: prompt.kind,
          authMode: job.cliAgent.authMode,
          modelId: explicitModelId,
          resumeSessionId: data.mode === 'resume' ? job.cliSessionId : null,
        });
      } else if (isGemini) {
        // Legacy Gemini CLI (`gemini`): MCP-шлюз и политика инструментов в файлах worktree (вне git).
        await this.worktrees.ensureWorktreeGitExclude(job.worktree.path, '.gemini/');
        const geminiDir = path.join(job.worktree.path, '.gemini');
        await mkdir(geminiDir, { recursive: true });
        await writeFile(
          path.join(geminiDir, 'settings.json'),
          buildGeminiWorkspaceSettings({ mcpBinPath, apiUrl, jobToken }),
          { encoding: 'utf8', mode: 0o600 },
        );
        const policyPath = path.join(elsyncDir, 'gemini-policy.toml');
        await writeFile(policyPath, buildGeminiPolicyToml(), 'utf8');
        cliArgs = buildGeminiCliArgs({
          prompt: data.promptText,
          systemPrompt,
          policyPath,
          modelId: explicitModelId,
          resume: data.mode === 'resume' && job.cliSessionId !== null,
        });
      } else {
        cliArgs = buildClaudeCliArgs({
          prompt: data.promptText,
          mcpConfigPath: mcpJsonPath,
          systemPrompt,
          kind: prompt.kind,
          modelId: explicitModelId,
          resumeSessionId: data.mode === 'resume' ? job.cliSessionId : null,
        });
      }

      await this.prisma.agentJob.update({
        where: { id: job.id },
        data: {
          status: 'RUNNING',
          ...(job.startedAt === null && { startedAt: new Date() }),
          error: Prisma.DbNull,
        },
      });
      this.emitJobStatus(data.tenantId, job.id, routineId, 'RUNNING');
      await this.lifecycleHooks?.onJobProgress(data.tenantId, job.id).catch(() => {});
      if (prompt.kind === 'CHAT_WORK') {
        this.notifyChatWorkThread(data.tenantId, prompt.chatThreadId);
      }

      const agentInstructionId =
        (await this.lifecycleHooks
          ?.findInstructionIdForJob(data.tenantId, job.id)
          .catch(() => null)) ?? null;

      const outcome = await this.runner.run({
        tenantId: data.tenantId,
        jobId: job.id,
        agentInstructionId,
        routineId,
        nodeKey,
        cliAgent: job.cliAgent,
        cwd: job.worktree.path,
        args: cliArgs,
        apiUrl,
        jobToken,
        explicitModelId,
        localOverride,
      });

      const current = await this.prisma.agentJob.findFirst({
        where: { id: job.id, tenantId: data.tenantId },
        select: { status: true },
      });
      if (!current || current.status === 'DISCARDED' || current.status === 'PUBLISHED') {
        return;
      }

      if (outcome.ok) {
        if (prompt.kind === 'CHAT_WORK') {
          const line = data.promptText.trim().split('\n')[0]?.trim() ?? '';
          const short = line.length > 72 ? `${line.slice(0, 69)}…` : line;
          await this.worktrees.snapshotWorkChanges(
            data.tenantId,
            job.id,
            `chat(work): ${short || 'правки агента'}`,
          );
        }
        await this.setStatus(data.tenantId, job.id, routineId, 'TESTING');
        const previewUrl = await this.tryStartPreviewInTesting({
          tenantId: data.tenantId,
          jobId: job.id,
          kind: prompt.kind,
          nodeKey,
          worktreePath: job.worktree.path,
        });
        await this.setStatus(data.tenantId, job.id, routineId, 'READY_FOR_REVIEW', previewUrl);
        if (prompt.kind === 'CHAT_WORK') {
          this.notifyChatWorkThread(data.tenantId, prompt.chatThreadId);
        }
        const handledByInstruction =
          (await this.lifecycleHooks
            ?.onJobFinished(data.tenantId, job.id, {
              ok: true,
              previewUrl,
              summary: outcome.summary ?? outcome.lastAssistantText,
            })
            .catch(() => false)) ?? false;
        if (!handledByInstruction && prompt.kind === 'CHAT_FILE_WRITE' && prompt.chatThreadId) {
          await this.publishChatFileWriteMessage(
            data.tenantId,
            job.id,
            prompt.chatThreadId,
            outcome,
          );
        }
      } else {
        const errMessage = outcome.errorMessage ?? 'CLI-агент завершился с ошибкой';
        await this.markFailed(
          data.tenantId,
          job.id,
          routineId,
          outcome.timedOut ? 'AGENT_JOB_TIMEOUT' : 'AGENT_JOB_FAILED',
          errMessage,
        );
        if (prompt.kind === 'CHAT_WORK') {
          this.notifyChatWorkThread(data.tenantId, prompt.chatThreadId);
        }
        const handledByInstruction =
          (await this.lifecycleHooks
            ?.onJobFinished(data.tenantId, job.id, {
              ok: false,
              errorMessage: errMessage,
            })
            .catch(() => false)) ?? false;
        if (!handledByInstruction && prompt.kind === 'CHAT_FILE_WRITE' && prompt.chatThreadId) {
          await this.publishChatFileWriteFailure(
            data.tenantId,
            prompt.chatThreadId,
            errMessage,
            outcome.tokenUsageId,
          ).catch((err: unknown) => {
            this.logger.warn(
              `Не удалось сохранить сообщение ошибки CHAT_FILE_WRITE для job ${job.id}: ${describeError(err)}`,
            );
          });
        }
      }
    } catch (error) {
      const errMessage = describeError(error);
      await this.markFailed(data.tenantId, data.jobId, routineId, 'AGENT_JOB_ERROR', errMessage);
      await this.lifecycleHooks
        ?.onJobFinished(data.tenantId, data.jobId, {
          ok: false,
          errorMessage: errMessage,
        })
        .catch(() => {});
    } finally {
      this.activeJobs.delete(data.jobId);
      if (tokenIssued) {
        await this.mcpTokens.revokeJobTokens(data.tenantId, data.jobId).catch((err: unknown) => {
          this.logger.warn(`Не удалось отозвать JOB токен ${data.jobId}: ${describeError(err)}`);
        });
      }
    }
  }

  private async resolveRoutineBuildModel(
    tenantId: string,
    promptModelId: string | undefined,
  ): Promise<string | null> {
    if (promptModelId?.trim()) return promptModelId.trim();
    const profile = await this.prisma.modelProfile.findUnique({
      where: { tenantId_purpose: { tenantId, purpose: 'routine_build' } },
      select: { primary: true },
    });
    const parsed = ModelRefSchema.nullable().safeParse(profile?.primary ?? null);
    return parsed.success && parsed.data ? parsed.data.modelId : null;
  }

  private async fetchExperienceHits(
    tenantId: string,
    query: string,
  ): Promise<
    Array<{ id: string; kind: string; title: string; text: string; graphSummary?: string }>
  > {
    try {
      const hits = await this.memory.searchByText({ tenantId, query, limit: 3 });
      return hits.map((h) => ({
        id: h.id,
        kind: h.payload.kind,
        title: h.payload.title,
        text: h.payload.text,
        ...(h.payload.graph_summary !== undefined && { graphSummary: h.payload.graph_summary }),
      }));
    } catch {
      return [];
    }
  }

  private async tryStartPreviewInTesting(params: {
    tenantId: string;
    jobId: string;
    kind: AgentJobKind | AgentJobKindV3;
    nodeKey: string | null;
    worktreePath: string;
  }): Promise<string | undefined> {
    if (params.kind === 'CHAT_FILE_WRITE') return undefined;
    if (process.env['ELSYNC_PREVIEW_IN_TESTING'] === '0' || !this.preview) return undefined;

    const hasServerPackage = existsSync(
      path.join(params.worktreePath, 'apps', 'server', 'package.json'),
    );
    if (!this.preview.hasCustomSpawner() && !hasServerPackage) {
      await this.appendTestingMessage(
        params.tenantId,
        params.jobId,
        params.nodeKey,
        'Превью не запущено: в worktree отсутствует пакет сервера',
      );
      return undefined;
    }

    try {
      const status = this.preview.isActive(params.jobId)
        ? await this.preview.restart(params.tenantId, params.jobId)
        : await this.preview.start(params.tenantId, params.jobId);
      return status.url ?? undefined;
    } catch (error) {
      const message = `Превью не запущено на этапе TESTING: ${describeError(error)}`;
      this.logger.warn(`Job ${params.jobId}: ${message}`);
      await this.appendTestingMessage(params.tenantId, params.jobId, params.nodeKey, message);
      return undefined;
    }
  }

  private async appendTestingMessage(
    tenantId: string,
    jobId: string,
    nodeKey: string | null,
    message: string,
  ): Promise<void> {
    const row = await this.prisma.agentMessage.create({
      data: {
        tenantId,
        jobId,
        nodeKey,
        role: 'system',
        kind: 'progress',
        content: { stage: 'testing', previewSkipped: true, message } as Prisma.InputJsonValue,
      },
    });
    const dto: AgentMessage = {
      id: row.id,
      jobId: row.jobId,
      ...(row.nodeKey !== null && { nodeId: row.nodeKey }),
      role: 'system',
      kind: 'progress',
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    };
    this.realtime.publish(tenantId, 'agent.message', dto, { jobId });
  }

  private async setStatus(
    tenantId: string,
    jobId: string,
    routineId: string | null | undefined,
    status: AgentJobStatus,
    previewUrl?: string,
  ): Promise<void> {
    await this.prisma.agentJob.update({
      where: { id: jobId },
      data: { status },
    });
    this.emitJobStatus(tenantId, jobId, routineId, status, previewUrl);
  }

  private async markFailed(
    tenantId: string,
    jobId: string,
    routineId: string | null | undefined,
    code: string,
    message: string,
  ): Promise<void> {
    await this.prisma.agentJob.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        finishedAt: new Date(),
        error: { code, message } as Prisma.InputJsonValue,
      },
    });
    this.emitJobStatus(tenantId, jobId, routineId, 'FAILED');
  }

  private async publishChatFileWriteMessage(
    tenantId: string,
    jobId: string,
    chatThreadId: string,
    outcome: CliRunOutcome,
  ): Promise<void> {
    const diff = await this.worktrees.getDiff(tenantId, jobId);
    const thread = await this.prisma.chatThread.findFirst({
      where: { id: chatThreadId, tenantId },
      select: { id: true },
    });
    if (!thread) return;

    const rawText = outcome.summary?.trim() || outcome.lastAssistantText?.trim() || '';
    const content = rawText
      ? SecretScrubber.scrubString(rawText)
      : 'Изменения подготовлены в worktree и готовы к проверке.';

    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.chatMessage.create({
        data: {
          tenantId,
          threadId: chatThreadId,
          role: 'assistant',
          content,
          fileDiff: diff as unknown as Prisma.InputJsonValue,
          ...(outcome.tokenUsageId && { tokenUsageId: outcome.tokenUsageId }),
        },
      });
      await tx.chatThread.update({
        where: { id: chatThreadId },
        data: { updatedAt: new Date() },
      });
      return created;
    });

    this.realtime.publish(tenantId, 'chat.message', toChatMessageDto(row), {
      chatId: chatThreadId,
    });
  }

  private async publishChatFileWriteFailure(
    tenantId: string,
    chatThreadId: string,
    errorMessage: string,
    tokenUsageId: string | null,
  ): Promise<void> {
    const thread = await this.prisma.chatThread.findFirst({
      where: { id: chatThreadId, tenantId },
      select: { id: true },
    });
    if (!thread) return;

    const content = `Ошибка выполнения задачи: ${SecretScrubber.scrubString(errorMessage)}`;
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.chatMessage.create({
        data: {
          tenantId,
          threadId: chatThreadId,
          role: 'assistant',
          content,
          ...(tokenUsageId && { tokenUsageId }),
        },
      });
      await tx.chatThread.update({
        where: { id: chatThreadId },
        data: { updatedAt: new Date() },
      });
      return created;
    });

    this.realtime.publish(tenantId, 'chat.message', toChatMessageDto(row), {
      chatId: chatThreadId,
    });
  }

  private emitJobStatus(
    tenantId: string,
    jobId: string,
    routineId: string | null | undefined,
    status: AgentJobStatus,
    previewUrl?: string,
  ): void {
    this.realtime.publish(
      tenantId,
      'agent.job.status',
      { jobId, status, ...(previewUrl !== undefined && { previewUrl }) },
      { jobId, ...(routineId ? { workflowId: routineId } : {}) },
    );
  }
}
