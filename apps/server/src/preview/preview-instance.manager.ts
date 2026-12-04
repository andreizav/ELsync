import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { promisify } from 'node:util';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type {
  AgentJobStatus,
  AgentMessage,
  PreviewLifecycleStatus,
  PreviewStatus,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { RedisService } from '../redis/redis.service.js';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { WorktreeService } from '../worktrees/worktree.service.js';
import {
  PREVIEW_COMMAND_RUNNER,
  PREVIEW_CONFIG,
  PREVIEW_SPAWN_FN,
  buildPreviewChildEnv,
  createDefaultPreviewCommandRunner,
  defaultPreviewSpawn,
  detectPreviewBuildPlan,
  isPreviewMode,
  previewServerEntryPath,
  type PreviewCommandRunner,
  type PreviewModuleConfig,
  type PreviewSpawnFn,
} from './preview-build.js';
import { previewTokenRedisKey } from './preview-proxy.service.js';

const execFileAsync = promisify(execFile);

const DEFAULT_PORT_MIN = 4100;
const DEFAULT_PORT_MAX = 4199;
const DEFAULT_HEALTH_INTERVAL_MS = 30_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 3_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const CHILD_STOP_GRACE_MS = 2_000;
const MAX_OUTPUT_CHARS = 4_000;

interface ManagedPreview {
  tenantId: string;
  jobId: string;
  worktreeId: string;
  routineId: string | null;
  status: PreviewLifecycleStatus;
  port: number | null;
  url: string | null;
  hasWebBuild: boolean;
  lastHealthCheckAt: string | null;
  error: string | null;
  child: ChildProcess | null;
  healthTimer: ReturnType<typeof setInterval> | null;
  stopping: boolean;
  outputTail: string;
}

function readIntOption(
  explicit: number | undefined,
  envKeys: readonly string[],
  fallback: number,
  minValue = 1,
): number {
  if (explicit !== undefined && Number.isFinite(explicit) && explicit >= minValue) {
    return Math.floor(explicit);
  }
  for (const key of envKeys) {
    const raw = process.env[key]?.trim();
    if (!raw) continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= minValue) {
      return Math.floor(parsed);
    }
  }
  return fallback;
}

function toPreviewStatusDto(entry: ManagedPreview): PreviewStatus {
  return {
    jobId: entry.jobId,
    status: entry.status,
    port: entry.port,
    url: entry.url,
    hasWebBuild: entry.hasWebBuild,
    lastHealthCheckAt: entry.lastHealthCheckAt,
    error: entry.error,
  };
}

async function isTcpPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => {
      resolve(false);
    });
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function terminateChildProcess(
  child: ChildProcess,
  graceMs = CHILD_STOP_GRACE_MS,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    let finished = false;
    const done = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(graceTimer);
      resolve();
    };
    const graceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // уже завершён
      }
      done();
    }, graceMs);
    graceTimer.unref();

    child.once('close', done);
    child.once('exit', done);
    try {
      child.kill('SIGTERM');
    } catch {
      done();
    }
  });
}

/**
 * Управляет жизненным циклом preview-инстансов (§10.5, T08b Phase 4):
 * - выделение свободного порта из пула 127.0.0.1:4100–4199 (DB + bind test);
 * - определение набора сборки по `git diff --name-only <baseCommit>...HEAD`;
 * - запуск `node <wt>/apps/server/dist/main.js` в режиме `ELSYNC_MODE=preview`;
 * - периодический health-check (30 с) с публикацией `agent.job.status` + `AgentMessage` при сбое;
 * - остановка при `discard` / `publish` / завершении сервера (`onModuleDestroy`).
 */
@Injectable()
export class PreviewInstanceManager implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PreviewInstanceManager.name);
  private readonly commandRunner: PreviewCommandRunner;
  private readonly spawnFn: PreviewSpawnFn;
  private readonly customSpawnerProvided: boolean;
  private readonly instances = new Map<string, ManagedPreview>();
  private readonly reservedPorts = new Set<number>();
  private readonly jobLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeService,
    private readonly worktrees: WorktreeService,
    @Optional() @Inject(PREVIEW_COMMAND_RUNNER) commandRunner?: PreviewCommandRunner | null,
    @Optional() @Inject(PREVIEW_SPAWN_FN) spawnFn?: PreviewSpawnFn | null,
    @Optional() @Inject(PREVIEW_CONFIG) private readonly config?: PreviewModuleConfig | null,
  ) {
    this.commandRunner = commandRunner ?? createDefaultPreviewCommandRunner();
    this.customSpawnerProvided = Boolean(spawnFn);
    this.spawnFn = spawnFn ?? defaultPreviewSpawn;
  }

  hasCustomSpawner(): boolean {
    return this.customSpawnerProvided;
  }

  onModuleInit(): void {
    if (isPreviewMode()) return;
    this.worktrees.onBeforeWorktreeCleanup(async (tenantId, jobId) => {
      await this.stop(tenantId, jobId);
    });
  }

  async onModuleDestroy(): Promise<void> {
    const activeEntries = [...this.instances.values()];
    for (const entry of activeEntries) {
      entry.stopping = true;
      if (entry.healthTimer) {
        clearInterval(entry.healthTimer);
        entry.healthTimer = null;
      }
    }

    await Promise.allSettled(
      activeEntries.map(async (entry) => {
        if (entry.child) {
          await terminateChildProcess(entry.child);
          entry.child = null;
        }
        if (entry.port !== null) {
          this.reservedPorts.delete(entry.port);
        }
        await this.clearWorktreePreviewColumns(entry.worktreeId).catch(() => {});
        await this.deletePreviewCookieToken(entry.jobId).catch(() => {});
        entry.status = 'stopped';
        entry.port = null;
        entry.url = null;
      }),
    );
  }

  isActive(jobId: string): boolean {
    const entry = this.instances.get(jobId);
    return entry?.status === 'running' && entry.port !== null;
  }

  async getStatus(tenantId: string, jobId: string): Promise<PreviewStatus> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const entry = this.instances.get(jobId);
    if (entry) {
      return toPreviewStatusDto(entry);
    }
    const wt = job.worktree;
    if (wt?.previewPort) {
      return {
        jobId,
        status: 'running',
        port: wt.previewPort,
        url: wt.previewUrl ?? `/preview/${jobId}/`,
        hasWebBuild: false,
        lastHealthCheckAt: null,
        error: null,
      };
    }
    return {
      jobId,
      status: 'stopped',
      port: null,
      url: null,
      hasWebBuild: false,
      lastHealthCheckAt: null,
      error: null,
    };
  }

  async start(tenantId: string, jobId: string): Promise<PreviewStatus> {
    return this.withJobLock(jobId, () => this.startUnlocked(tenantId, jobId));
  }

  async stop(tenantId: string, jobId: string): Promise<PreviewStatus> {
    return this.withJobLock(jobId, () => this.stopUnlocked(tenantId, jobId));
  }

  async restart(tenantId: string, jobId: string): Promise<PreviewStatus> {
    return this.withJobLock(jobId, async () => {
      await this.stopUnlocked(tenantId, jobId);
      return this.startUnlocked(tenantId, jobId);
    });
  }

  private async startUnlocked(tenantId: string, jobId: string): Promise<PreviewStatus> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = job.worktree;
    if (!wt) {
      throw new ElsyncError(
        'WORKTREE_NOT_FOUND',
        'У задачи отсутствует worktree',
        { jobId },
        {
          status: 409,
        },
      );
    }
    if (wt.status === 'MERGED' || wt.status === 'DISCARDED') {
      throw new ElsyncError(
        'WORKTREE_CLOSED',
        `Worktree задачи ${jobId} уже закрыт (${wt.status})`,
        { jobId, status: wt.status },
        { status: 409 },
      );
    }

    const existing = this.instances.get(jobId);
    if (existing && existing.status === 'running' && existing.child && existing.port !== null) {
      return toPreviewStatusDto(existing);
    }
    if (existing) {
      await this.cleanupEntry(existing);
    }

    const routineId = wt.workflowId ?? null;
    const entry: ManagedPreview = {
      tenantId,
      jobId,
      worktreeId: wt.id,
      routineId,
      status: 'building',
      port: null,
      url: null,
      hasWebBuild: false,
      lastHealthCheckAt: null,
      error: null,
      child: null,
      healthTimer: null,
      stopping: false,
      outputTail: '',
    };
    this.instances.set(jobId, entry);

    let allocatedPort: number | null = null;
    try {
      const changedFiles = await this.readChangedFiles(wt.path, wt.baseCommit);
      const buildPlan = detectPreviewBuildPlan(changedFiles);
      entry.hasWebBuild = buildPlan.needsWebBuild;

      // Свежий worktree (режим `/work`) ещё не собирался: без `dist` сервера и shared превью не
      // стартует — собираем всё; дальше — только затронутые пакеты и их зависимые.
      const firstBuild = !existsSync(previewServerEntryPath(wt.path));
      const buildRes = await this.commandRunner.run({
        cwd: wt.path,
        command: 'pnpm',
        args: firstBuild ? ['build'] : ['--filter', `...[${wt.baseCommit}]`, 'build'],
        phase: 'build',
        jobId,
        baseCommit: wt.baseCommit,
      });
      if (!buildRes.ok) {
        throw new ElsyncError(
          'PREVIEW_BUILD_FAILED',
          `Сборка preview завершилась с ошибкой: ${buildRes.message ?? 'build failed'}`,
          { jobId, phase: 'build' },
          { status: 500 },
        );
      }

      if (buildPlan.needsWebBuild) {
        const webBuildRes = await this.commandRunner.run({
          cwd: wt.path,
          command: 'pnpm',
          args: ['--filter', 'web', 'build', '--base-href', `/preview/${jobId}/`],
          phase: 'web_build',
          jobId,
          baseCommit: wt.baseCommit,
        });
        if (!webBuildRes.ok) {
          throw new ElsyncError(
            'PREVIEW_WEB_BUILD_FAILED',
            `Сборка web для preview завершилась с ошибкой: ${webBuildRes.message ?? 'web build failed'}`,
            { jobId, phase: 'web_build' },
            { status: 500 },
          );
        }
      }

      allocatedPort = await this.allocatePort(wt.id);
      const previewUrl = `/preview/${jobId}/`;
      entry.status = 'starting';
      entry.port = allocatedPort;
      entry.url = previewUrl;

      const childEnv = buildPreviewChildEnv({
        jobId,
        port: allocatedPort,
        worktreePath: wt.path,
        hasWebBuild: buildPlan.needsWebBuild,
      });
      const child = this.spawnFn({
        command: process.execPath,
        args: [previewServerEntryPath(wt.path)],
        cwd: wt.path,
        env: childEnv,
        jobId,
        port: allocatedPort,
        hasWebBuild: buildPlan.needsWebBuild,
      });
      entry.child = child;

      child.stdout?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        entry.outputTail = (entry.outputTail + text).slice(-MAX_OUTPUT_CHARS);
      });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        entry.outputTail = (entry.outputTail + text).slice(-MAX_OUTPUT_CHARS);
      });

      await this.prisma.worktree.update({
        where: { id: wt.id },
        data: {
          previewPort: allocatedPort,
          previewPid: child.pid ?? null,
          previewUrl: null,
        },
      });

      await this.waitForStartupHealth(entry, allocatedPort, child);

      await this.prisma.worktree.update({
        where: { id: wt.id },
        data: {
          previewPort: allocatedPort,
          previewPid: child.pid ?? null,
          previewUrl,
        },
      });

      entry.status = 'running';
      entry.lastHealthCheckAt = new Date().toISOString();
      entry.error = null;

      child.once('close', (code, signal) => {
        if (entry.stopping || entry.status !== 'running') return;
        const tail = SecretScrubber.scrubString(entry.outputTail.trim());
        const reason = `Превью-инстанс завершился неожиданно (code=${String(code)}, signal=${String(signal)})${tail ? `: ${tail.slice(-500)}` : ''}`;
        void this.handleRuntimeFailure(entry, reason);
      });

      this.startHealthCheckLoop(entry);

      const latestJob = await this.prisma.agentJob.findFirst({
        where: { id: jobId, tenantId },
        select: { status: true },
      });
      const currentStatus: AgentJobStatus = latestJob?.status ?? job.status;
      this.realtime.publish(
        tenantId,
        'agent.job.status',
        { jobId, status: currentStatus, previewUrl, previewStatus: 'running' },
        { jobId, ...(routineId ? { workflowId: routineId } : {}) },
      );

      return toPreviewStatusDto(entry);
    } catch (error) {
      const message = SecretScrubber.scrubString(describeError(error));
      await this.cleanupFailedStartup(entry, allocatedPort);
      entry.status = 'failed';
      entry.error = message;
      entry.port = null;
      entry.url = null;
      await this.recordPreviewFailure(entry, message).catch(() => {});
      throw error;
    }
  }

  private async stopUnlocked(tenantId: string, jobId: string): Promise<PreviewStatus> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const entry = this.instances.get(jobId);
    if (entry) {
      await this.cleanupEntry(entry);
      entry.status = 'stopped';
      entry.port = null;
      entry.url = null;
      entry.error = null;
    } else if (job.worktreeId) {
      await this.clearWorktreePreviewColumns(job.worktreeId);
    }
    await this.deletePreviewCookieToken(jobId);

    return entry
      ? toPreviewStatusDto(entry)
      : {
          jobId,
          status: 'stopped',
          port: null,
          url: null,
          hasWebBuild: false,
          lastHealthCheckAt: null,
          error: null,
        };
  }

  private async readChangedFiles(wtPath: string, baseCommit: string): Promise<string[]> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', wtPath, 'diff', '--name-only', `${baseCommit}...HEAD`],
        { maxBuffer: 4 * 1024 * 1024 },
      );
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    } catch (error) {
      throw new ElsyncError(
        'PREVIEW_GIT_DIFF_FAILED',
        `Не удалось определить diff для preview: ${describeError(error)}`,
        { baseCommit },
        { status: 500 },
      );
    }
  }

  private async allocatePort(worktreeId: string): Promise<number> {
    const portMin = readIntOption(
      this.config?.portMin,
      ['PREVIEW_PORT_MIN', 'ELSYNC_PREVIEW_PORT_MIN'],
      DEFAULT_PORT_MIN,
      1,
    );
    const portMax = readIntOption(
      this.config?.portMax,
      ['PREVIEW_PORT_MAX', 'ELSYNC_PREVIEW_PORT_MAX'],
      DEFAULT_PORT_MAX,
      portMin,
    );

    const activeRows = await this.prisma.worktree.findMany({
      where: {
        previewPort: { not: null },
        status: { in: ['CREATING', 'ACTIVE', 'TESTING', 'READY', 'MERGING'] },
        id: { not: worktreeId },
      },
      select: { previewPort: true },
    });
    const usedDbPorts = new Set(
      activeRows.map((r) => r.previewPort).filter((p): p is number => p !== null),
    );

    for (let port = portMin; port <= portMax; port++) {
      if (usedDbPorts.has(port) || this.reservedPorts.has(port)) continue;
      this.reservedPorts.add(port);
      const available = await isTcpPortAvailable(port, '127.0.0.1');
      if (available) {
        return port;
      }
      this.reservedPorts.delete(port);
    }

    throw new ElsyncError(
      'PREVIEW_PORT_EXHAUSTED',
      `Нет свободных портов для preview в диапазоне ${portMin}-${portMax}`,
      { portMin, portMax },
      { status: 503 },
    );
  }

  private async waitForStartupHealth(
    entry: ManagedPreview,
    port: number,
    child: ChildProcess,
  ): Promise<void> {
    const startupTimeoutMs = readIntOption(
      this.config?.startupTimeoutMs,
      ['PREVIEW_STARTUP_TIMEOUT_MS'],
      DEFAULT_STARTUP_TIMEOUT_MS,
      200,
    );
    const healthTimeoutMs = readIntOption(
      this.config?.healthTimeoutMs,
      ['PREVIEW_HEALTH_TIMEOUT_MS'],
      DEFAULT_HEALTH_TIMEOUT_MS,
      100,
    );

    let earlyExit: string | null = null;
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      const tail = SecretScrubber.scrubString(entry.outputTail.trim());
      earlyExit = `Процесс preview завершился при запуске (code=${String(code)}, signal=${String(signal)})${tail ? `: ${tail.slice(-500)}` : ''}`;
    };
    const onError = (err: Error): void => {
      earlyExit = `Ошибка запуска preview: ${SecretScrubber.scrubString(describeError(err))}`;
    };
    child.once('close', onExit);
    child.once('error', onError);

    try {
      const deadline = Date.now() + startupTimeoutMs;
      while (Date.now() < deadline) {
        if (earlyExit !== null) {
          throw new ElsyncError('PREVIEW_START_FAILED', earlyExit, { port }, { status: 500 });
        }
        const ok = await this.probeHealth(port, Math.min(healthTimeoutMs, 1000));
        if (ok) return;
        await new Promise((r) => setTimeout(r, 80));
      }
      throw new ElsyncError(
        'PREVIEW_START_TIMEOUT',
        `Превью-инстанс не ответил на /api/v1/health за ${startupTimeoutMs} мс`,
        { port },
        { status: 500 },
      );
    } finally {
      child.off('close', onExit);
      child.off('error', onError);
    }
  }

  private async probeHealth(port: number, timeoutMs: number): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private startHealthCheckLoop(entry: ManagedPreview): void {
    if (entry.healthTimer) {
      clearInterval(entry.healthTimer);
    }
    const intervalMs = readIntOption(
      this.config?.healthIntervalMs,
      ['PREVIEW_HEALTH_INTERVAL_MS'],
      DEFAULT_HEALTH_INTERVAL_MS,
      50,
    );
    const timeoutMs = readIntOption(
      this.config?.healthTimeoutMs,
      ['PREVIEW_HEALTH_TIMEOUT_MS'],
      DEFAULT_HEALTH_TIMEOUT_MS,
      50,
    );

    const timer = setInterval(() => {
      if (entry.stopping || entry.status !== 'running' || entry.port === null) return;
      const port = entry.port;
      void this.probeHealth(port, timeoutMs).then((ok) => {
        if (entry.stopping || entry.status !== 'running') return;
        if (ok) {
          entry.lastHealthCheckAt = new Date().toISOString();
          return;
        }
        void this.handleRuntimeFailure(entry, `Health-check preview (127.0.0.1:${port}) не прошёл`);
      });
    }, intervalMs);
    timer.unref();
    entry.healthTimer = timer;
  }

  private async handleRuntimeFailure(entry: ManagedPreview, reason: string): Promise<void> {
    if (entry.stopping || entry.status === 'failed' || entry.status === 'stopped') return;
    entry.status = 'failed';
    entry.error = reason;
    entry.lastHealthCheckAt = new Date().toISOString();
    if (entry.healthTimer) {
      clearInterval(entry.healthTimer);
      entry.healthTimer = null;
    }

    const oldPort = entry.port;
    const oldChild = entry.child;
    entry.port = null;
    entry.url = null;
    entry.child = null;

    if (oldChild) {
      await terminateChildProcess(oldChild).catch(() => {});
    }
    if (oldPort !== null) {
      this.reservedPorts.delete(oldPort);
    }

    await this.clearWorktreePreviewColumns(entry.worktreeId).catch(() => {});
    await this.deletePreviewCookieToken(entry.jobId).catch(() => {});
    await this.recordPreviewFailure(entry, reason).catch((err: unknown) => {
      this.logger.warn(`Ошибка публикации сбоя preview ${entry.jobId}: ${describeError(err)}`);
    });
  }

  private async recordPreviewFailure(entry: ManagedPreview, reason: string): Promise<void> {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: entry.jobId, tenantId: entry.tenantId },
      select: { status: true, nodeKey: true },
    });
    if (!job) return;

    const cleanReason = SecretScrubber.scrubString(reason);
    const msgRow = await this.prisma.agentMessage.create({
      data: {
        tenantId: entry.tenantId,
        jobId: entry.jobId,
        nodeKey: job.nodeKey,
        role: 'system',
        kind: 'text',
        content: {
          previewStatus: 'failed',
          message: cleanReason,
        } as Prisma.InputJsonValue,
      },
    });

    const msgDto: AgentMessage = {
      id: msgRow.id,
      jobId: msgRow.jobId,
      ...(msgRow.nodeKey !== null && { nodeId: msgRow.nodeKey }),
      role: 'system',
      kind: 'text',
      content: msgRow.content,
      createdAt: msgRow.createdAt.toISOString(),
    };
    this.realtime.publish(entry.tenantId, 'agent.message', msgDto, { jobId: entry.jobId });
    this.realtime.publish(
      entry.tenantId,
      'agent.job.status',
      {
        jobId: entry.jobId,
        status: job.status,
        previewStatus: 'failed',
        error: cleanReason,
      },
      { jobId: entry.jobId, ...(entry.routineId ? { workflowId: entry.routineId } : {}) },
    );
  }

  private async cleanupFailedStartup(
    entry: ManagedPreview,
    allocatedPort: number | null,
  ): Promise<void> {
    entry.stopping = true;
    if (entry.healthTimer) {
      clearInterval(entry.healthTimer);
      entry.healthTimer = null;
    }
    if (entry.child) {
      await terminateChildProcess(entry.child).catch(() => {});
      entry.child = null;
    }
    if (allocatedPort !== null) {
      this.reservedPorts.delete(allocatedPort);
    }
    await this.clearWorktreePreviewColumns(entry.worktreeId).catch(() => {});
    entry.stopping = false;
  }

  private async cleanupEntry(entry: ManagedPreview): Promise<void> {
    entry.stopping = true;
    if (entry.healthTimer) {
      clearInterval(entry.healthTimer);
      entry.healthTimer = null;
    }
    if (entry.child) {
      await terminateChildProcess(entry.child).catch(() => {});
      entry.child = null;
    }
    if (entry.port !== null) {
      this.reservedPorts.delete(entry.port);
    }
    await this.clearWorktreePreviewColumns(entry.worktreeId).catch(() => {});
    entry.stopping = false;
  }

  private async clearWorktreePreviewColumns(worktreeId: string): Promise<void> {
    await this.prisma.worktree.updateMany({
      where: { id: worktreeId },
      data: { previewPort: null, previewPid: null, previewUrl: null },
    });
  }

  private async deletePreviewCookieToken(jobId: string): Promise<void> {
    if (!this.redis.isConfigured) return;
    const client = this.redis.getClient();
    if (!client) return;
    await client.del(previewTokenRedisKey(jobId));
  }

  private async loadJobWithWorktree(tenantId: string, jobId: string) {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      include: { worktree: true },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }
    return job;
  }

  private async withJobLock<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.jobLocks.get(jobId) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.jobLocks.set(
      jobId,
      prev.catch(() => {}).then(() => gate),
    );
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release?.();
    }
  }
}
