import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AgentPromptSchema,
  SettingDefinitionSchema,
  agentJobKindToV3,
  agentPathAllowlist,
  type AgentGatesResult,
  type AgentJobKind,
  type AgentJobKindV3,
  type AgentJobStatus,
  type AgentJobView,
  type AgentTaskItem,
  type AgentMessage,
  type DiffFile,
  type GateCheckResult,
  type PublishAgentJobResponse,
  type PublishStage,
  type RebaseAgentJobResponse,
  type RoutineGraph,
  type WorktreeDiff,
} from '@elsync/shared';
import type { Redis } from 'ioredis';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma, type WorktreeKind, type WorktreeStatus } from '../generated/prisma/client.js';
import { MemoryService } from '../memory/memory.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { RedisService } from '../redis/redis.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import { toAgentInstructionView } from '../agents/agent-instruction-mapper.js';
import { discoverClaudeBinary, discoverGeminiBinary } from '../agents/cli-agents.service.js';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { settingSecretName } from '../settings/settings.service.js';
import {
  ALLOWLIST_CONFIRM_OPTIONS,
  ALLOWLIST_CONFIRM_TITLE,
  buildAllowlistConfirmBody,
  extractAllowlistPathsFromBody,
} from './allowlist-confirm.js';

const execFileAsync = promisify(execFile);

export const WORKTREE_COMMAND_RUNNER = Symbol('WORKTREE_COMMAND_RUNNER');

export type GateStage = 'build' | 'typecheck' | 'test';
export type GateMode = 'testing' | 'publish';

export interface WorktreeCommandRunner {
  runGateStep(params: {
    cwd: string;
    stage: GateStage;
    mode: GateMode;
    baseCommit: string;
    context: 'worktree' | 'post_merge';
  }): Promise<GateCheckResult>;
  /** Зависимости нового worktree (`pnpm install` из общего store); нет метода — шаг пропускается. */
  installDependencies?(cwd: string): Promise<GateCheckResult>;
}

/** Итог `git diff --numstat` между двумя коммитами. */
export interface DiffTotals {
  filesChanged: number;
  additions: number;
  deletions: number;
}

export const EMPTY_DIFF_TOTALS: DiffTotals = { filesChanged: 0, additions: 0, deletions: 0 };

/** `git diff --numstat` → число файлов и строк (бинарные файлы — `-`, строки не считаются). */
export function parseNumstatTotals(numstat: string): DiffTotals {
  const totals = { ...EMPTY_DIFF_TOTALS };
  for (const line of numstat.split('\n')) {
    if (!line.trim()) continue;
    const [add, del] = line.split('\t');
    totals.filesChanged += 1;
    totals.additions += Number(add) || 0;
    totals.deletions += Number(del) || 0;
  }
  return totals;
}

const MAX_PATCH_CHARS = 120_000;

const SECRET_DIFF_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
  /ya29\.[0-9A-Za-z._-]{10,}/,
  /ghp_[0-9A-Za-z]{20,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/,
];

const FORBIDDEN_PATH_PATTERNS: readonly string[] = [
  'apps/server/prisma/migrations/**',
  '.env',
  '.env.*',
  '**/.env*',
  'docker/**',
  'scripts/**',
];

export function matchGlobPath(relPath: string, pattern: string): boolean {
  const normalized = relPath.split(path.sep).join('/');
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '@@GLOBSTAR_SLASH@@')
    .replace(/\*\*/g, '@@GLOBSTAR@@')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/@@GLOBSTAR_SLASH@@/g, '(?:.+/)?')
    .replace(/@@GLOBSTAR@@/g, '.*');
  return new RegExp(`^${escaped}$`).test(normalized);
}

function sortNodesTopologically<T extends { nodeKey: string }>(
  nodes: readonly T[],
  edges: ReadonlyArray<{ fromNodeKey: string; toNodeKey: string }>,
): T[] {
  const byKey = new Map(nodes.map((n) => [n.nodeKey, n]));
  const inDegree = new Map<string, number>(nodes.map((n) => [n.nodeKey, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.nodeKey, []]));
  for (const e of edges) {
    if (byKey.has(e.fromNodeKey) && byKey.has(e.toNodeKey)) {
      adj.get(e.fromNodeKey)?.push(e.toNodeKey);
      inDegree.set(e.toNodeKey, (inDegree.get(e.toNodeKey) ?? 0) + 1);
    }
  }
  const queue = nodes.filter((n) => (inDegree.get(n.nodeKey) ?? 0) === 0).map((n) => n.nodeKey);
  const ordered: T[] = [];
  while (queue.length > 0) {
    const key = queue.shift();
    if (key === undefined) continue;
    const item = byKey.get(key);
    if (item) ordered.push(item);
    for (const next of adj.get(key) ?? []) {
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  if (ordered.length < nodes.length) {
    const seen = new Set(ordered.map((n) => n.nodeKey));
    for (const n of nodes) if (!seen.has(n.nodeKey)) ordered.push(n);
  }
  return ordered;
}

function slugifyBranchPart(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || `job-${randomUUID().slice(0, 8)}`;
}

function kindToWorktreeKind(kind: AgentJobKind | AgentJobKindV3): WorktreeKind {
  switch (agentJobKindToV3(kind)) {
    case 'CREATE_WORKFLOW':
    case 'EDIT_WORKFLOW':
    case 'EDIT_NODE':
      return 'WORKFLOW';
    case 'CREATE_NODE':
      return 'NODE';
    case 'ADD_SETTING':
      return 'SETTING';
    case 'CHAT_FILE_WRITE':
    case 'CHAT_WORK':
      return 'CHAT';
  }
}

/** Префикс ветки V3 (`feat/workflow-*`, `feat/node-*`, `feat/setting-*`, `feat/chat-*`). */
function kindToBranchPrefix(wtKind: WorktreeKind): string {
  return wtKind.toLowerCase();
}

export function createPnpmCommandRunner(): WorktreeCommandRunner {
  return {
    async runGateStep({ cwd, stage, mode, baseCommit }): Promise<GateCheckResult> {
      const started = Date.now();
      const args = mode === 'testing' ? ['--filter', `...[${baseCommit}]`, stage] : [stage];
      try {
        await execFileAsync('pnpm', args, {
          cwd,
          timeout: 300_000,
          maxBuffer: 10 * 1024 * 1024,
        });
        return { ok: true, durationMs: Math.max(0, Date.now() - started) };
      } catch (error) {
        const stderr =
          typeof (error as { stderr?: unknown }).stderr === 'string'
            ? (error as { stderr: string }).stderr
            : describeError(error);
        return {
          ok: false,
          durationMs: Math.max(0, Date.now() - started),
          message: SecretScrubber.scrubString(stderr).slice(-2000),
        };
      }
    },
    async installDependencies(cwd): Promise<GateCheckResult> {
      const started = Date.now();
      try {
        // Общий store pnpm: пакеты берутся жёсткими ссылками, сеть — только при промахе кэша.
        await execFileAsync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
          cwd,
          timeout: 600_000,
          maxBuffer: 10 * 1024 * 1024,
        });
        return { ok: true, durationMs: Math.max(0, Date.now() - started) };
      } catch (error) {
        const stderr =
          typeof (error as { stderr?: unknown }).stderr === 'string'
            ? (error as { stderr: string }).stderr
            : describeError(error);
        return {
          ok: false,
          durationMs: Math.max(0, Date.now() - started),
          message: SecretScrubber.scrubString(stderr).slice(-2000),
        };
      }
    },
  };
}

/**
 * Управление git worktree, гейтами, диффом и публикацией (`WorktreeService`, §10.4, §10.6, T08a).
 */
@Injectable()
export class WorktreeService {
  private readonly logger = new Logger(WorktreeService.name);
  private readonly runner: WorktreeCommandRunner;
  private localGitChain: Promise<void> = Promise.resolve();
  private readonly beforeCleanupListeners = new Set<
    (tenantId: string, jobId: string) => Promise<void>
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly routines: WorkflowsService,
    private readonly audit: AuditService,
    private readonly memory: MemoryService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(WORKTREE_COMMAND_RUNNER) runner?: WorktreeCommandRunner | null,
  ) {
    this.runner = runner ?? createPnpmCommandRunner();
  }

  onBeforeWorktreeCleanup(listener: (tenantId: string, jobId: string) => Promise<void>): void {
    this.beforeCleanupListeners.add(listener);
  }

  private async notifyBeforeWorktreeCleanup(tenantId: string, jobId: string): Promise<void> {
    for (const listener of this.beforeCleanupListeners) {
      await listener(tenantId, jobId).catch((err: unknown) => {
        this.logger.warn(`Cleanup hook failed for job ${jobId}: ${describeError(err)}`);
      });
    }
  }

  private get repoDir(): string {
    return path.resolve(process.env['ELSYNC_REPO_DIR']?.trim() || process.cwd());
  }

  private get worktreesDir(): string {
    const raw = process.env['ELSYNC_WORKTREES_DIR']?.trim();
    if (raw) return path.resolve(raw);
    return path.resolve(this.repoDir, '..', 'elsync-worktrees');
  }

  private get maxActiveWorktrees(): number {
    const raw = Number(process.env['MAX_ACTIVE_WORKTREES'] ?? 5);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 5;
  }

  /** Корень основного репозитория (`ELSYNC_REPO_DIR`), где живёт `main`. */
  resolveRepoDir(): string {
    return this.repoDir;
  }

  /** Каталог worktree (`ELSYNC_WORKTREES_DIR`, вне репозитория). */
  resolveWorktreesDir(): string {
    return this.worktreesDir;
  }

  /** Сериализует операции над `main` (публикация, откат) — общий `lock:git`. */
  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.withGitLock(fn);
  }

  /** Ставит зависимости в worktree, если их ещё нет (`node_modules`); `null` — шаг не нужен. */
  async ensureWorktreeDependencies(wtPath: string): Promise<GateCheckResult | null> {
    if (!this.runner.installDependencies) return null;
    if (existsSync(path.join(wtPath, 'node_modules'))) return null;
    return this.runner.installDependencies(wtPath);
  }

  /** Полные гейты (build, typecheck, test) в каталоге — для отката публикации. */
  async runFullGates(cwd: string, baseCommit: string): Promise<Record<GateStage, GateCheckResult>> {
    const stages: GateStage[] = ['build', 'typecheck', 'test'];
    const results = await Promise.all(
      stages.map((stage) =>
        this.runner.runGateStep({ cwd, stage, mode: 'publish', baseCommit, context: 'worktree' }),
      ),
    );
    const [build, typecheck, test] = results;
    const missing: GateCheckResult = { ok: false, durationMs: 0, message: 'гейт не запущен' };
    return { build: build ?? missing, typecheck: typecheck ?? missing, test: test ?? missing };
  }

  /** Убирает git worktree и его ветку (worktree вне БД, например временный для отката). */
  async removeGitWorktree(wtPath: string, branch: string): Promise<void> {
    const repoReal = await realpath(this.repoDir);
    await this.cleanupGitWorktree(repoReal, wtPath, branch);
  }

  /**
   * Режим `/work`: коммитит незакоммиченные правки агента в ветку worktree и считает дифф —
   * этого хода (от прошлого снимка) и всей ветки (от `baseCommit`).
   */
  async snapshotWorkChanges(
    tenantId: string,
    jobId: string,
    message: string,
  ): Promise<{ branch: string; headCommit: string; turn: DiffTotals; total: DiffTotals }> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = this.requireWorktree(job);
    await this.commitDirtyWorktreeChanges(wt.path, message);
    const headCommit = await this.git(wt.path, ['rev-parse', 'HEAD']);
    const previous = wt.headCommit ?? wt.baseCommit;
    const turn =
      previous === headCommit
        ? EMPTY_DIFF_TOTALS
        : parseNumstatTotals(
            await this.git(wt.path, ['diff', '--numstat', `${previous}..${headCommit}`]),
          );
    const total =
      wt.baseCommit === headCommit
        ? EMPTY_DIFF_TOTALS
        : parseNumstatTotals(
            await this.git(wt.path, ['diff', '--numstat', `${wt.baseCommit}..${headCommit}`]),
          );
    await this.prisma.worktree.update({ where: { id: wt.id }, data: { headCommit } });
    return { branch: wt.branch, headCommit, turn, total };
  }

  /** Дифф всей ветки worktree от `baseCommit` до `headCommit` (без пересчёта коммитов). */
  async branchTotals(tenantId: string, jobId: string): Promise<DiffTotals> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = this.requireWorktree(job);
    const head = wt.headCommit ?? wt.baseCommit;
    if (head === wt.baseCommit) return EMPTY_DIFF_TOTALS;
    return parseNumstatTotals(
      await this.git(wt.path, ['diff', '--numstat', `${wt.baseCommit}..${head}`]),
    );
  }

  /** Создаёт изолированный worktree вне репозитория и `AgentJob` (для тестов T08a и оркестратора T08b). */
  async createWorktreeForJob(
    tenantId: string,
    promptRaw: unknown,
    options: {
      slugHint?: string;
      cliAgentId?: string;
      actor?: AuditActor;
      initialStatus?: AgentJobStatus;
      initialWorktreeStatus?: WorktreeStatus;
    } = {},
  ): Promise<AgentJobView> {
    const prompt = AgentPromptSchema.parse(promptRaw);
    const wtKind = kindToWorktreeKind(prompt.kind);

    const repoReal = await realpath(this.repoDir);
    await mkdir(this.worktreesDir, { recursive: true });
    const worktreesReal = await realpath(this.worktreesDir);

    if (worktreesReal === repoReal || worktreesReal.startsWith(repoReal + path.sep)) {
      throw new ElsyncError(
        'WORKTREE_PATH_INSIDE_REPO',
        'ELSYNC_WORKTREES_DIR должен находиться вне ELSYNC_REPO_DIR (§10.4)',
        { repoDir: repoReal, worktreesDir: worktreesReal },
        { status: 500 },
      );
    }

    const activeCount = await this.prisma.worktree.count({
      where: { tenantId, status: { in: ['CREATING', 'ACTIVE', 'READY', 'TESTING', 'MERGING'] } },
    });
    if (activeCount >= this.maxActiveWorktrees) {
      throw new ElsyncError(
        'WORKTREE_LIMIT_EXCEEDED',
        `Достигнут лимит активных worktree (${this.maxActiveWorktrees})`,
        { activeCount, limit: this.maxActiveWorktrees },
        { status: 409 },
      );
    }

    const cliAgentId =
      options.cliAgentId ?? (await this.resolveCliAgentId(tenantId, prompt.model.agent));
    const baseSlug = slugifyBranchPart(options.slugHint ?? prompt.text);
    const branchPrefix = kindToBranchPrefix(wtKind);

    let chosenSlug = baseSlug;
    let branch = `feat/${branchPrefix}-${baseSlug}`;
    for (let idx = 1; idx <= 50; idx++) {
      const candidateSlug = idx === 1 ? baseSlug : `${baseSlug}-${idx}`;
      const candidateBranch = `feat/${branchPrefix}-${candidateSlug}`;
      const [dbExists, gitExists] = await Promise.all([
        this.prisma.worktree.findUnique({
          where: { branch: candidateBranch },
          select: { id: true },
        }),
        this.gitBranchExists(repoReal, candidateBranch),
      ]);
      if (!dbExists && !gitExists) {
        chosenSlug = candidateSlug;
        branch = candidateBranch;
        break;
      }
    }

    const wtPath = path.join(worktreesReal, `${branchPrefix}-${chosenSlug}`);
    const baseCommit = await this.git(repoReal, ['rev-parse', 'HEAD']);
    await this.git(repoReal, ['worktree', 'add', '-b', branch, wtPath, 'main']);
    await this.ensureWorktreeGitExclude(wtPath, '.elsync/');

    const job = await this.prisma.$transaction(async (tx) => {
      const workflowId = prompt.workflowId ?? prompt.routineId;
      const wt = await tx.worktree.create({
        data: {
          tenantId,
          kind: wtKind,
          slug: chosenSlug,
          branch,
          path: wtPath,
          baseCommit,
          headCommit: baseCommit,
          status: options.initialWorktreeStatus ?? 'READY',
          ...(workflowId && { workflowId }),
        },
      });
      const createdJob = await tx.agentJob.create({
        data: {
          tenantId,
          worktreeId: wt.id,
          kind: prompt.kind,
          status: options.initialStatus ?? 'READY_FOR_REVIEW',
          prompt: prompt as unknown as Prisma.InputJsonValue,
          cliAgentId,
        },
      });
      await this.audit.record(
        {
          tenantId,
          actor: { ...options.actor, agentJobId: createdJob.id },
          action: 'agent_job.worktree.create',
          target: `agent_job:${createdJob.id}`,
          details: { kind: prompt.kind, branch, worktreePath: wtPath },
        },
        tx,
      );
      return createdJob;
    });

    return toAgentJobView(job);
  }

  /** Незавершённые задачи (не опубликованы и не отброшены) — для экрана «Текущие задачи». */
  async listActiveJobs(tenantId: string): Promise<AgentTaskItem[]> {
    const rows = await this.prisma.agentJob.findMany({
      where: { tenantId, status: { notIn: ['PUBLISHED', 'DISCARDED'] } },
      include: { worktree: { select: { branch: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 100,
    });
    return rows.map((row) => ({
      ...toAgentJobView(row),
      branch: row.worktree?.branch ?? null,
    }));
  }

  async getJob(tenantId: string, jobId: string): Promise<AgentJobView> {
    const job = await this.prisma.agentJob.findFirst({ where: { id: jobId, tenantId } });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }
    return toAgentJobView(job);
  }

  async getJobMessages(tenantId: string, jobId: string): Promise<AgentMessage[]> {
    await this.getJob(tenantId, jobId);
    const rows = await this.prisma.agentMessage.findMany({
      where: { tenantId, jobId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      jobId: row.jobId,
      ...(row.nodeKey !== null && { nodeId: row.nodeKey }),
      role: row.role as AgentMessage['role'],
      kind: row.kind as AgentMessage['kind'],
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async approveNode(
    tenantId: string,
    jobId: string,
    nodeKey: string,
    actor: AuditActor,
  ): Promise<{ approved: true; nodeId: string }> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.workflowId ?? prompt.routineId ?? job.worktree?.workflowId;
    if (!routineId) {
      throw new ElsyncError(
        'ROUTINE_NOT_ATTACHED',
        'У задачи нет привязанной рутины для подтверждения узла',
        { jobId },
        { status: 400 },
      );
    }

    const routine = await this.prisma.workflow.findFirst({
      where: { id: routineId, tenantId },
      select: { draftVersionId: true },
    });
    const draftVersionId = routine?.draftVersionId;
    if (!draftVersionId) {
      throw new ElsyncError(
        'ROUTINE_DRAFT_NOT_FOUND',
        'Черновик/DEMO версия рутины не найдена',
        { routineId },
        { status: 404 },
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const node = await tx.nodeInstance.findFirst({
        where: { workflowVersionId: draftVersionId, tenantId, nodeKey },
      });
      if (!node) {
        throw new ElsyncError('NODE_NOT_FOUND', 'Узел не найден', { nodeKey }, { status: 404 });
      }
      await tx.nodeInstance.update({ where: { id: node.id }, data: { approvedAt: new Date() } });

      const ver = await tx.workflowVersion.findUniqueOrThrow({
        where: { id: draftVersionId },
      });
      const graph = ver.graph as unknown as RoutineGraph;
      const updatedGraph: RoutineGraph = {
        ...graph,
        nodes: graph.nodes.map((n) => (n.id === nodeKey ? { ...n, approved: true } : n)),
      };
      await tx.workflowVersion.update({
        where: { id: ver.id },
        data: { graph: updatedGraph as unknown as Prisma.InputJsonValue },
      });
      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: jobId },
          action: 'agent_job.node.approve',
          target: `agent_job:${jobId}:node:${nodeKey}`,
          details: { routineId, nodeKey },
        },
        tx,
      );
    });

    return { approved: true, nodeId: nodeKey };
  }

  async getDiff(tenantId: string, jobId: string): Promise<WorktreeDiff> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = this.requireWorktree(job);
    const kind = AgentPromptSchema.parse(job.prompt).kind;

    await this.commitDirtyWorktreeChanges(wt.path, `chore(elsync): snapshot ${job.id}`);
    const headCommit = await this.git(wt.path, ['rev-parse', 'HEAD']);
    await this.prisma.worktree.update({ where: { id: wt.id }, data: { headCommit } });

    const { files, patch, truncated } = await this.computeDiffDetails(
      wt.path,
      wt.baseCommit,
      headCommit,
      kind,
    );
    const behindMainCount = await this.computeBehindMainCount(wt.path, headCommit);

    return {
      jobId: job.id,
      branch: wt.branch,
      baseCommit: wt.baseCommit,
      headCommit,
      behindMainCount,
      files,
      ...(patch !== undefined && { patch }),
      truncated,
    };
  }

  /** Rebase ветки worktree на свежий `main` и повторный прогон гейтов (§10.4, §18). */
  async rebaseOnMain(
    tenantId: string,
    jobId: string,
    actor: AuditActor = {},
  ): Promise<RebaseAgentJobResponse> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = this.requireWorktree(job);
    if (
      job.status === 'PUBLISHED' ||
      job.status === 'DISCARDED' ||
      wt.status === 'MERGED' ||
      wt.status === 'DISCARDED'
    ) {
      throw new ElsyncError(
        'WORKTREE_REBASE_INVALID_STATE',
        'Ветка уже завершена и не может быть обновлена из main',
        { jobId, status: job.status },
        { status: 409 },
      );
    }

    await this.commitDirtyWorktreeChanges(wt.path, `chore(elsync): pre-rebase ${job.id}`);
    const mainHead = await this.git(wt.path, ['rev-parse', 'main']);
    try {
      await this.git(wt.path, ['rebase', 'main']);
    } catch (error) {
      await this.git(wt.path, ['rebase', '--abort']).catch(() => {});
      throw new ElsyncError(
        'WORKTREE_REBASE_CONFLICT',
        `Конфликт при обновлении ветки из main: ${describeError(error)}`,
        { jobId, branch: wt.branch },
        { status: 409 },
      );
    }

    const headCommit = await this.git(wt.path, ['rev-parse', 'HEAD']);
    await this.prisma.worktree.update({
      where: { id: wt.id },
      data: { baseCommit: mainHead, headCommit },
    });

    const gatesOut = await this.runGates(tenantId, job.id, 'publish', actor);
    const behindMainCount = await this.computeBehindMainCount(wt.path, headCommit);

    await this.audit.record({
      tenantId,
      actor: { ...actor, agentJobId: job.id },
      action: 'agent_job.rebase',
      target: `agent_job:${job.id}`,
      details: { branch: wt.branch, baseCommit: mainHead, headCommit, behindMainCount },
    });

    return {
      jobId: job.id,
      branch: wt.branch,
      baseCommit: mainHead,
      headCommit,
      behindMainCount,
      gates: gatesOut.result,
    };
  }

  private async computeBehindMainCount(wtPath: string, headCommit: string): Promise<number> {
    try {
      const raw = await this.git(wtPath, ['rev-list', '--count', `${headCommit}..main`]);
      const parsed = Number.parseInt(raw.trim(), 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    } catch {
      return 0;
    }
  }

  async runGates(
    tenantId: string,
    jobId: string,
    mode: GateMode = 'publish',
    actor: AuditActor = {},
  ): Promise<{
    result: AgentGatesResult;
    forbiddenViolations: string[];
    secretFindings: string[];
    unconfirmedAllowlistViolations: string[];
  }> {
    const totalStart = Date.now();
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = this.requireWorktree(job);
    const kind = AgentPromptSchema.parse(job.prompt).kind;

    await this.commitDirtyWorktreeChanges(wt.path, `chore(elsync): gate snapshot ${job.id}`);
    const headCommit = await this.git(wt.path, ['rev-parse', 'HEAD']);

    const { files, secretFindings } = await this.computeDiffDetails(
      wt.path,
      wt.baseCommit,
      headCommit,
      kind,
    );

    const forbiddenViolations = files
      .filter((f) => FORBIDDEN_PATH_PATTERNS.some((p) => matchGlobPath(f.path, p)))
      .map((f) => f.path);

    const outsidePaths = files.filter((f) => f.outsideAllowlist).map((f) => f.path);
    const unconfirmedAllowlistViolations = await this.resolveUnconfirmedAllowlist(
      tenantId,
      job.id,
      outsidePaths,
    );

    const [buildRes, typecheckRes, testRes] = await Promise.all([
      this.runner.runGateStep({
        cwd: wt.path,
        stage: 'build',
        mode,
        baseCommit: wt.baseCommit,
        context: 'worktree',
      }),
      this.runner.runGateStep({
        cwd: wt.path,
        stage: 'typecheck',
        mode,
        baseCommit: wt.baseCommit,
        context: 'worktree',
      }),
      this.runner.runGateStep({
        cwd: wt.path,
        stage: 'test',
        mode,
        baseCommit: wt.baseCommit,
        context: 'worktree',
      }),
    ]);

    const allowlistOk =
      forbiddenViolations.length === 0 &&
      secretFindings.length === 0 &&
      unconfirmedAllowlistViolations.length === 0;

    const allViolations = [
      ...forbiddenViolations.map((p) => `FORBIDDEN:${p}`),
      ...secretFindings,
      ...unconfirmedAllowlistViolations,
    ];

    const result: AgentGatesResult = {
      jobId: job.id,
      build: buildRes,
      typecheck: typecheckRes,
      test: testRes,
      allowlist: { ok: allowlistOk, violations: allViolations },
      durationMs: Math.max(0, Date.now() - totalStart),
    };

    await this.prisma.agentMessage.create({
      data: {
        tenantId,
        jobId: job.id,
        role: 'system',
        kind: 'gate_result',
        content: result as unknown as Prisma.InputJsonValue,
      },
    });
    await this.audit.record({
      tenantId,
      actor: { ...actor, agentJobId: job.id },
      action: 'agent_job.gates',
      target: `agent_job:${job.id}`,
      details: { mode, allowlistOk, buildOk: buildRes.ok, testOk: testRes.ok },
    });
    this.realtime.publish(tenantId, 'agent.gates.result', result, { jobId: job.id });

    return {
      result,
      forbiddenViolations,
      secretFindings,
      unconfirmedAllowlistViolations,
    };
  }

  async publish(
    tenantId: string,
    jobId: string,
    actor: AuditActor,
  ): Promise<PublishAgentJobResponse> {
    return this.withGitLock(() => this.publishUnderLock(tenantId, jobId, actor));
  }

  async discard(tenantId: string, jobId: string, actor: AuditActor): Promise<{ discarded: true }> {
    return this.withGitLock(async () => {
      const job = await this.loadJobWithWorktree(tenantId, jobId);
      await this.notifyBeforeWorktreeCleanup(tenantId, job.id);
      const wt = job.worktree;
      if (wt) {
        const repoReal = await realpath(this.repoDir);
        await this.cleanupGitWorktree(repoReal, wt.path, wt.branch);
        await this.prisma.worktree.update({
          where: { id: wt.id },
          data: { status: 'DISCARDED', removedAt: new Date() },
        });
      }
      await this.prisma.agentJob.update({
        where: { id: job.id },
        data: { status: 'DISCARDED', finishedAt: new Date() },
      });
      await this.prisma.workflow.updateMany({
        where: { tenantId, worktreeJobId: job.id },
        data: { worktreeJobId: null },
      });
      await this.prisma.chatThread.updateMany({
        where: { tenantId, worktreeJobId: job.id },
        data: { worktreeJobId: null },
      });
      await this.prisma.mcpAccessToken.updateMany({
        where: { tenantId, jobId: job.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record({
        tenantId,
        actor: { ...actor, agentJobId: job.id },
        action: 'agent_job.discard',
        target: `agent_job:${job.id}`,
      });
      await this.emitInstructionViewForJob(tenantId, job.id);
      return { discarded: true };
    });
  }

  private async publishUnderLock(
    tenantId: string,
    jobId: string,
    actor: AuditActor,
  ): Promise<PublishAgentJobResponse> {
    const job = await this.loadJobWithWorktree(tenantId, jobId);
    const wt = this.requireWorktree(job);
    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.workflowId ?? prompt.routineId ?? wt.workflowId;
    const repoReal = await realpath(this.repoDir);

    const emitStage = (stage: PublishStage, ok: boolean, message?: string): void => {
      this.realtime.publish(
        tenantId,
        'agent.publish.progress',
        { jobId, stage, ok, ...(message !== undefined && { message }) },
        { jobId },
      );
    };

    // 1) Проверяем подтверждение узлов DEMO-сценария (§10.6 #4)
    const v3Kind = agentJobKindToV3(prompt.kind);
    if (
      routineId &&
      (v3Kind === 'CREATE_WORKFLOW' || v3Kind === 'EDIT_WORKFLOW' || v3Kind === 'EDIT_NODE')
    ) {
      const routineRow = await this.prisma.workflow.findFirst({
        where: { id: routineId, tenantId },
        select: { draftVersionId: true },
      });
      if (routineRow?.draftVersionId) {
        const unapproved = await this.prisma.nodeInstance.findMany({
          where: { workflowVersionId: routineRow.draftVersionId, tenantId, approvedAt: null },
          select: { nodeKey: true },
        });
        if (unapproved.length > 0) {
          emitStage('gates', false, 'Не все узлы отмечены Done');
          throw new ElsyncError(
            'PUBLISH_NODES_NOT_APPROVED',
            'Перед публикацией отметьте Done для всех узлов DEMO-рутины',
            { nodeKeys: unapproved.map((n) => n.nodeKey) },
            { status: 409 },
          );
        }
      }
    }

    // 2) Гейты перед публикацией (§10.6 #1-3)
    const gates = await this.runGates(tenantId, jobId, 'publish', actor);
    if (
      !gates.result.build.ok ||
      !gates.result.typecheck.ok ||
      !gates.result.test.ok ||
      !gates.result.allowlist.ok
    ) {
      emitStage('gates', false, 'Гейты публикации не пройдены');
      throw new ElsyncError(
        gates.secretFindings.length > 0
          ? 'PUBLISH_SECRET_DETECTED'
          : gates.forbiddenViolations.length > 0
            ? 'PUBLISH_FORBIDDEN_PATH'
            : !gates.result.allowlist.ok
              ? 'PUBLISH_ALLOWLIST_CONFIRM_REQUIRED'
              : 'PUBLISH_GATES_FAILED',
        'Публикация заблокирована гейтами',
        gates,
        { status: 409 },
      );
    }
    emitStage('gates', true);

    await this.prisma.agentJob.update({ where: { id: job.id }, data: { status: 'PUBLISHING' } });

    // 3) Merge в main с 1 автоматической попыткой rebase при конфликте
    const routineName = routineId
      ? ((await this.prisma.workflow.findFirst({ where: { id: routineId, tenantId } }))?.name ??
        wt.slug)
      : wt.slug;

    const mergeType = wt.kind.toLowerCase();
    const mergeMessage = `feat(${mergeType}): ${routineName} [elsync-job:${job.id}]`;

    let mergeCommit: string;
    try {
      await this.git(repoReal, ['checkout', 'main']);
      try {
        await this.git(repoReal, ['merge', '--no-ff', wt.branch, '-m', mergeMessage]);
      } catch {
        await this.git(repoReal, ['merge', '--abort']).catch(() => {});
        await this.git(wt.path, ['rebase', 'main']);
        const reGates = await this.runGates(tenantId, jobId, 'publish', actor);
        if (
          !reGates.result.build.ok ||
          !reGates.result.typecheck.ok ||
          !reGates.result.test.ok ||
          !reGates.result.allowlist.ok
        ) {
          throw new Error('Гейты после rebase не пройдены');
        }
        await this.git(repoReal, ['merge', '--no-ff', wt.branch, '-m', mergeMessage]);
      }
      mergeCommit = await this.git(repoReal, ['rev-parse', 'HEAD']);
      emitStage('merge', true, mergeCommit);
    } catch (error) {
      await this.prisma.agentJob.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          error: { code: 'PUBLISH_MERGE_FAILED', message: describeError(error) },
        },
      });
      emitStage('merge', false, describeError(error));
      throw new ElsyncError(
        'PUBLISH_MERGE_FAILED',
        `Ошибка merge в main: ${describeError(error)}`,
        undefined,
        {
          status: 409,
        },
      );
    }

    // 4) Генерация SKILL.md (§10.8) + синхронизация SettingDefinition из JSON
    let skillPathRel: string | undefined;
    let skillCommit: string | undefined;
    if (routineId) {
      const skillRes = await this.generateAndCommitRoutineSkill(
        repoReal,
        tenantId,
        routineId,
        mergeCommit,
        prompt.text,
      );
      if (skillRes) {
        skillPathRel = skillRes.relPath;
        skillCommit = skillRes.commitHash;
      }
    }
    emitStage('skill', true, skillPathRel);

    await this.syncSettingsDefinitionsFromRepo(repoReal, tenantId);

    // 5) Проверка сборки main после merge; при поломке — git revert + Alert (§10.6)
    const postBuild = await this.runner.runGateStep({
      cwd: repoReal,
      stage: 'build',
      mode: 'publish',
      baseCommit: mergeCommit,
      context: 'post_merge',
    });

    if (!postBuild.ok) {
      emitStage('restart', false, postBuild.message);
      const revertCommit = await (async () => {
        if (skillCommit) {
          await this.git(repoReal, ['revert', '--no-edit', skillCommit]).catch(() => {});
        }
        await this.git(repoReal, ['revert', '-m', '1', '--no-edit', mergeCommit]);
        return this.git(repoReal, ['rev-parse', 'HEAD']);
      })();

      const alertMsg = `Мёрж ${mergeCommit.slice(0, 7)} автоматически откачен (${revertCommit.slice(0, 7)}): ${postBuild.message ?? 'build failed'}`;

      let alertId: string | undefined;
      if (routineId) {
        const latestStep = await this.prisma.workflowRunStep.findFirst({
          where: { tenantId, run: { workflowId: routineId } },
          orderBy: { startedAt: 'desc' },
          select: { id: true, workflowRunId: true },
        });
        if (latestStep) {
          const alert = await this.prisma.alert.create({
            data: {
              tenantId,
              workflowId: routineId,
              workflowRunId: latestStep.workflowRunId,
              stepId: latestStep.id,
              severity: 'error',
              title: 'Откат публикации: сломанная сборка main',
              message: alertMsg,
              actions: ['abort_run'],
              allowFreeText: false,
              status: 'OPEN',
              channels: ['ui'],
            },
          });
          alertId = alert.id;
          this.realtime.publish(tenantId, 'alert.created', {
            id: alert.id,
            runId: latestStep.workflowRunId,
            stepId: latestStep.id,
            routineId,
            origin: {
              tenantId,
              namespace: `routine:${routineId}`,
              runId: latestStep.workflowRunId,
              sourceType: 'api',
              triggeredAt: new Date().toISOString(),
            },
            severity: 'error',
            title: alert.title,
            message: alert.message,
            actions: ['abort_run'],
            allowFreeText: false,
            status: 'OPEN',
            channels: ['ui'],
          });
        }
      }

      await this.prisma.agentMessage.create({
        data: {
          tenantId,
          jobId: job.id,
          role: 'system',
          kind: 'text',
          content: {
            alert: true,
            severity: 'error',
            title: 'Откат публикации: сломанная сборка main',
            message: alertMsg,
            mergeCommit,
            revertCommit,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      await this.audit.record({
        tenantId,
        actor: { ...actor, agentJobId: job.id },
        action: 'agent_job.publish.reverted',
        target: `agent_job:${job.id}`,
        details: { mergeCommit, revertCommit, ...(alertId && { alertId }) },
      });

      await this.prisma.agentJob.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          error: {
            code: 'PUBLISH_BUILD_REVERTED',
            message: postBuild.message ?? 'build failed',
            mergeCommit,
            revertCommit,
          },
        },
      });
      this.realtime.publish(
        tenantId,
        'agent.job.status',
        { jobId: job.id, status: 'FAILED' },
        { jobId: job.id, ...(routineId && { workflowId: routineId }) },
      );

      throw new ElsyncError(
        'PUBLISH_BUILD_REVERTED',
        'Сборка main после мёржа сломалась; выполнен автоматический revert-коммит',
        { mergeCommit, revertCommit, ...(alertId !== undefined && { alertId }) },
        { status: 500 },
      );
    }

    // 6) Публикация БД + индексация в Qdrant + restart signal + cleanup worktree
    if (routineId) {
      const rRow = await this.prisma.workflow.findFirst({
        where: { id: routineId, tenantId },
        select: { draftVersionId: true },
      });
      if (rRow?.draftVersionId) {
        await this.routines.publishVersion(tenantId, routineId, rRow.draftVersionId, actor, {
          gitCommit: mergeCommit,
        });
      }
    }

    await this.indexExperienceOnPublish(tenantId, job.id, wt, prompt.text, routineId ?? undefined);
    await this.indexInstructionExperienceOnPublish(tenantId, job.id, wt.branch);
    emitStage('index', true);

    await this.notifyBeforeWorktreeCleanup(tenantId, job.id);

    this.realtime.publish(tenantId, 'server.restarting', { reason: 'publish', etaSec: 5 });
    emitStage('restart', true);

    await this.cleanupGitWorktree(repoReal, wt.path, wt.branch);
    await this.prisma.$transaction(async (tx) => {
      await tx.worktree.update({
        where: { id: wt.id },
        data: { status: 'MERGED', mergeCommit, mergedAt: new Date(), removedAt: new Date() },
      });
      await tx.agentJob.update({
        where: { id: job.id },
        data: { status: 'PUBLISHED', finishedAt: new Date() },
      });
      // Задача больше не активна: рутина и тред чата отвязываются (можно начать новую правку).
      await tx.workflow.updateMany({
        where: { tenantId, worktreeJobId: job.id },
        data: { worktreeJobId: null },
      });
      await tx.chatThread.updateMany({
        where: { tenantId, worktreeJobId: job.id },
        data: { worktreeJobId: null },
      });
      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: job.id },
          action: 'agent_job.publish',
          target: `agent_job:${job.id}`,
          details: {
            mergeCommit,
            branch: wt.branch,
            ...(skillPathRel && { skillPath: skillPathRel }),
          },
        },
        tx,
      );
    });

    emitStage('cleanup', true);
    emitStage('done', true, mergeCommit);
    await this.emitInstructionViewForJob(tenantId, job.id);

    return {
      jobId: job.id,
      status: 'PUBLISHED',
      mergeCommit,
      ...(skillPathRel !== undefined && { skillPath: skillPathRel }),
    };
  }

  private async generateAndCommitRoutineSkill(
    repoDir: string,
    tenantId: string,
    routineId: string,
    mergeCommit: string,
    originalPrompt: string,
  ): Promise<{ relPath: string; commitHash: string } | null> {
    const routine = await this.prisma.workflow.findFirst({
      where: { id: routineId, tenantId },
      include: {
        folder: true,
        draftVersion: {
          include: {
            nodeInstances: { include: { nodeDefinition: true } },
            edges: true,
            triggers: true,
          },
        },
        publishedVersion: {
          include: {
            nodeInstances: { include: { nodeDefinition: true } },
            edges: true,
            triggers: true,
          },
        },
      },
    });
    if (!routine) return null;
    const version = routine.draftVersion ?? routine.publishedVersion;
    const nodes = sortNodesTopologically(version?.nodeInstances ?? [], version?.edges ?? []);
    const graphSummary = nodes.map((n) => n.nodeDefinition.key).join(' → ') || '(пусто)';
    const triggerList =
      (version?.triggers ?? []).map((t) => `${t.type}${t.enabled ? '' : ' (off)'}`).join(', ') ||
      'MANUAL';

    const nodeLines = nodes
      .map(
        (n) =>
          `- \`${n.nodeDefinition.key}@${n.nodeDefinition.version}\` (\`${n.nodeKey}\`): mode=${n.contextMode}`,
      )
      .join('\n');

    const md = [
      '---',
      `name: workflow-${routine.slug}`,
      `description: ${routine.description ?? routine.name}`,
      '---',
      `# ${routine.name}`,
      `- Папка: ${routine.folder.name} · Статус: PUBLISHED · Версия: v${version?.version ?? 1} · Коммит: ${mergeCommit.slice(0, 7)}`,
      `- Граф: ${graphSummary}`,
      `- Триггеры: ${triggerList}`,
      '',
      '## Узлы и настройки',
      nodeLines || '- (нет узлов)',
      '',
      '## Как изменять',
      'Правки — только через AgentJob EDIT_WORKFLOW/EDIT_NODE (worktree → гейты → publish). Исходный промпт и правки из чата:',
      originalPrompt,
      '',
      '## Как проверять',
      '- `pnpm build && pnpm typecheck && pnpm test`',
      '',
    ].join('\n');

    const relPath = `.claude/skills/workflows/${routine.slug}/SKILL.md`;
    const absPath = path.join(repoDir, relPath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, md, 'utf8');
    await this.git(repoDir, ['add', relPath]);
    const commitHash = await this.gitAndHead(repoDir, [
      'commit',
      '-m',
      `chore(skills): workflow ${routine.slug}`,
    ]);
    return { relPath, commitHash };
  }

  private async indexExperienceOnPublish(
    tenantId: string,
    jobId: string,
    wt: { slug: string; branch: string },
    promptText: string,
    routineId?: string,
  ): Promise<void> {
    if (!routineId) return;
    try {
      const routine = await this.prisma.workflow.findFirst({
        where: { id: routineId, tenantId },
        include: {
          publishedVersion: {
            include: { nodeInstances: { include: { nodeDefinition: true } }, edges: true },
          },
        },
      });
      if (!routine) return;
      const nodes = sortNodesTopologically(
        routine.publishedVersion?.nodeInstances ?? [],
        routine.publishedVersion?.edges ?? [],
      );
      const graphSummary = nodes.map((n) => n.nodeDefinition.key).join(' → ');
      const now = new Date().toISOString();

      await this.memory.upsertTexts({
        tenantId,
        items: [
          {
            id: randomUUID(),
            text: promptText,
            payload: {
              namespace: `routine:${routine.id}`,
              kind: 'routine_prompt',
              ref: {
                routineId: routine.id,
                ...(routine.publishedVersionId && { routineVersionId: routine.publishedVersionId }),
              },
              title: routine.name,
              text: promptText,
              ...(graphSummary && { graph_summary: graphSummary }),
              success: true,
              lang: 'ru',
              created_at: now,
            },
          },
          ...(graphSummary
            ? [
                {
                  id: randomUUID(),
                  text: `${routine.name}: ${graphSummary}`,
                  payload: {
                    namespace: `routine:${routine.id}`,
                    kind: 'routine_architecture' as const,
                    ref: {
                      routineId: routine.id,
                      ...(routine.publishedVersionId && {
                        routineVersionId: routine.publishedVersionId,
                      }),
                    },
                    title: `${routine.name} (${wt.branch})`,
                    text: graphSummary,
                    graph_summary: graphSummary,
                    success: true,
                    lang: 'ru' as const,
                    created_at: now,
                  },
                },
              ]
            : []),
        ],
      });
    } catch (error) {
      // Если ai-worker / Qdrant недоступны в изолированном окружении, логируем предупреждение, но не рвём публикацию
      this.logger.warn(
        `Не удалось проиндексировать опыт в Qdrant для job ${jobId}: ${describeError(error)}`,
      );
    }
  }

  /**
   * V3-19: выборочная индексация опубликованной `agent_instruction` в `elsync_experience_v1`
   * (сырые реплики чата не индексируются никогда — инвариант 13).
   */
  private async indexInstructionExperienceOnPublish(
    tenantId: string,
    jobId: string,
    branch: string,
  ): Promise<void> {
    const instruction = await this.prisma.agentInstruction.findFirst({
      where: { tenantId, agentJobId: jobId },
      select: {
        id: true,
        namespace: true,
        workflowId: true,
        promptText: true,
        resultSummary: true,
      },
    });
    if (!instruction) return;

    const summaryText = instruction.resultSummary?.trim()
      ? `${instruction.promptText}\n\nИтог: ${instruction.resultSummary.trim()}`
      : instruction.promptText;
    const title = instruction.promptText.trim().split(/\r?\n/)[0]?.slice(0, 240) ?? branch;

    try {
      await this.memory.upsertTexts({
        tenantId,
        items: [
          {
            id: randomUUID(),
            text: summaryText,
            payload: {
              namespace: instruction.namespace,
              kind: 'instruction_result',
              ref: {
                instructionId: instruction.id,
                ...(instruction.workflowId ? { routineId: instruction.workflowId } : {}),
              },
              title: `${title} (${branch})`.slice(0, 300),
              text: summaryText,
              success: true,
              lang: 'ru',
              created_at: new Date().toISOString(),
            },
          },
        ],
      });
    } catch (error) {
      this.logger.warn(
        `Не удалось проиндексировать итог agent_instruction ${instruction.id} в Qdrant: ${describeError(error)}`,
      );
    }
  }

  /**
   * Публикует обновлённый `AgentInstructionView` (`PUBLISHED` / `DISCARDED`) без UPDATE в БД
   * (сохраняет инвариант «ровно 2 записи на инструкцию»).
   */
  private async emitInstructionViewForJob(tenantId: string, jobId: string): Promise<void> {
    const instruction = await this.prisma.agentInstruction.findFirst({
      where: { tenantId, agentJobId: jobId },
      include: {
        agentJob: {
          select: { id: true, status: true, error: true, worktree: { select: { branch: true } } },
        },
      },
    });
    if (!instruction) return;
    this.realtime.publish(
      tenantId,
      'agent.instruction.updated',
      toAgentInstructionView(instruction, instruction.agentJob),
    );
  }

  private async syncSettingsDefinitionsFromRepo(repoDir: string, tenantId: string): Promise<void> {
    const dir = path.join(repoDir, 'config', 'settings', 'definitions');
    let entries: string[];
    try {
      const { readdir } = await import('node:fs/promises');
      entries = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    } catch {
      return;
    }

    for (const file of entries) {
      try {
        const raw = JSON.parse(await readFile(path.join(dir, file), 'utf8')) as unknown;
        const def = SettingDefinitionSchema.parse(raw);
        const saved = await this.prisma.settingDefinition.upsert({
          where: { tenantId_key: { tenantId, key: def.key } },
          create: {
            tenantId,
            key: def.key,
            group: def.group,
            label: def.label as unknown as Prisma.InputJsonValue,
            ...(def.help !== undefined && { help: def.help as unknown as Prisma.InputJsonValue }),
            type: def.type,
            options: def.options ?? [],
            required: def.required,
            origin: def.origin,
          },
          update: {
            group: def.group,
            label: def.label as unknown as Prisma.InputJsonValue,
            ...(def.help !== undefined && { help: def.help as unknown as Prisma.InputJsonValue }),
            type: def.type,
            options: def.options ?? [],
            required: def.required,
          },
          select: { id: true },
        });
        if (def.type === 'secret') await this.linkPendingSettingSecret(tenantId, saved.id, def.key);
      } catch {
        // Игнорируем некорректные несвязанные json
      }
    }
  }

  /**
   * Ключ, введённый через карточку SECRET до публикации (`ADD_SETTING`), уже лежит секретом
   * `setting:<key>`, но определения в БД тогда ещё не было — связываем значение при публикации.
   */
  private async linkPendingSettingSecret(
    tenantId: string,
    definitionId: string,
    key: string,
  ): Promise<void> {
    const existing = await this.prisma.settingValue.findUnique({ where: { definitionId } });
    if (existing?.secretId) return;
    const secret = await this.prisma.secret.findUnique({
      where: { tenantId_name: { tenantId, name: settingSecretName(key) } },
      select: { id: true },
    });
    if (!secret) return;
    await this.prisma.settingValue.upsert({
      where: { definitionId },
      create: { tenantId, definitionId, value: Prisma.DbNull, secretId: secret.id },
      update: { value: Prisma.DbNull, secretId: secret.id },
    });
  }

  private async resolveUnconfirmedAllowlist(
    tenantId: string,
    jobId: string,
    outsidePaths: readonly string[],
  ): Promise<string[]> {
    if (outsidePaths.length === 0) return [];
    const sortedKey = [...outsidePaths].sort().join(',');

    const existing = await this.prisma.userInputRequest.findMany({
      where: { tenantId, jobId, kind: 'CONFIRM' },
      orderBy: { createdAt: 'desc' },
    });

    const confirmed = existing.find((r) => {
      if (r.status !== 'ANSWERED') return false;
      const extracted = extractAllowlistPathsFromBody(r.body);
      if (!extracted || [...extracted].sort().join(',') !== sortedKey) return false;
      const ans = r.answer as { confirmed?: boolean; choiceIds?: unknown } | null;
      if (ans?.confirmed === true) return true;
      if (ans?.confirmed === false) return false;
      return Array.isArray(ans?.choiceIds) && ans.choiceIds.includes('confirm');
    });
    if (confirmed) return [];

    const hasPending = existing.some((r) => {
      if (r.status !== 'PENDING') return false;
      const extracted = extractAllowlistPathsFromBody(r.body);
      return extracted !== null && [...extracted].sort().join(',') === sortedKey;
    });
    if (!hasPending) {
      const stalePendingIds = existing
        .filter((r) => r.status === 'PENDING' && extractAllowlistPathsFromBody(r.body) !== null)
        .map((r) => r.id);
      if (stalePendingIds.length > 0) {
        await this.prisma.userInputRequest.updateMany({
          where: { id: { in: stalePendingIds }, tenantId, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });
      }

      await this.prisma.userInputRequest.create({
        data: {
          tenantId,
          jobId,
          kind: 'CONFIRM',
          title: ALLOWLIST_CONFIRM_TITLE,
          body: buildAllowlistConfirmBody(outsidePaths),
          options: ALLOWLIST_CONFIRM_OPTIONS as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });
    }

    return [...outsidePaths];
  }

  private async computeDiffDetails(
    wtPath: string,
    baseCommit: string,
    headCommit: string,
    kind: AgentJobKind | AgentJobKindV3,
  ): Promise<{ files: DiffFile[]; patch?: string; truncated: boolean; secretFindings: string[] }> {
    const allowlist = agentPathAllowlist(kind);
    const numstatRaw = await this.git(wtPath, [
      'diff',
      '--numstat',
      `${baseCommit}..${headCommit}`,
    ]);
    const nameStatusRaw = await this.git(wtPath, [
      'diff',
      '--name-status',
      `${baseCommit}..${headCommit}`,
    ]);

    const statusByPath = new Map<string, { status: DiffFile['status']; oldPath?: string }>();
    for (const line of nameStatusRaw.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const code = parts[0]?.[0];
      if (code === 'R' && parts[1] && parts[2]) {
        statusByPath.set(parts[2], { status: 'renamed', oldPath: parts[1] });
      } else if (parts[1]) {
        const mapped: DiffFile['status'] =
          code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified';
        statusByPath.set(parts[1], { status: mapped });
      }
    }

    const files: DiffFile[] = [];
    for (const line of numstatRaw.split('\n')) {
      if (!line.trim()) continue;
      const [addStr, delStr, ...rest] = line.split('\t');
      const rawFilePath = rest.join('\t');
      if (!rawFilePath) continue;
      const additions = Number(addStr) || 0;
      const deletions = Number(delStr) || 0;
      const st = statusByPath.get(rawFilePath) ?? { status: 'modified' as const };
      const insideAllowlist = allowlist.some((pattern) => matchGlobPath(rawFilePath, pattern));
      files.push({
        path: rawFilePath,
        status: st.status,
        ...(st.oldPath !== undefined && { oldPath: st.oldPath }),
        additions,
        deletions,
        outsideAllowlist: !insideAllowlist,
      });
    }

    const rawPatch = await this.git(wtPath, ['diff', `${baseCommit}..${headCommit}`]);
    const secretFindings: string[] = [];
    for (const line of rawPatch.split('\n')) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      if (SECRET_DIFF_PATTERNS.some((re) => re.test(line))) {
        secretFindings.push('SECRET_PATTERN_IN_DIFF');
        break;
      }
    }

    const scrubbed = SecretScrubber.scrubString(rawPatch);
    const truncated = scrubbed.length > MAX_PATCH_CHARS;
    const patch = truncated ? scrubbed.slice(0, MAX_PATCH_CHARS) : scrubbed;

    return {
      files,
      ...(patch.length > 0 && { patch }),
      truncated,
      secretFindings,
    };
  }

  /** Добавляет шаблон (например `.elsync/`) в git `info/exclude`, чтобы служебные файлы не попали в diff и коммиты. */
  async ensureWorktreeGitExclude(wtPath: string, pattern: string): Promise<void> {
    const excludeRaw = await this.git(wtPath, ['rev-parse', '--git-path', 'info/exclude']);
    const excludePath = path.resolve(wtPath, excludeRaw);
    await mkdir(path.dirname(excludePath), { recursive: true });
    const existing = await readFile(excludePath, 'utf8').catch(() => '');
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(pattern)) return;
    const prefix = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
    await writeFile(excludePath, `${existing}${prefix}${pattern}\n`, 'utf8');
  }

  private async commitDirtyWorktreeChanges(wtPath: string, message: string): Promise<void> {
    await this.ensureWorktreeGitExclude(wtPath, '.elsync/');
    const status = await this.git(wtPath, ['status', '--porcelain']);
    if (!status.trim()) return;
    await this.git(wtPath, ['add', '-A']);
    await this.git(wtPath, ['commit', '-m', message]);
  }

  private async cleanupGitWorktree(
    repoReal: string,
    wtPath: string,
    branch: string,
  ): Promise<void> {
    await this.git(repoReal, ['worktree', 'remove', '--force', wtPath]).catch(async () => {
      await rm(wtPath, { recursive: true, force: true });
      await this.git(repoReal, ['worktree', 'prune']).catch(() => {});
    });
    await this.git(repoReal, ['branch', '-D', branch]).catch(() => {});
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

  private requireWorktree<
    T extends { worktree: Prisma.WorktreeGetPayload<Record<string, never>> | null },
  >(job: T) {
    if (!job.worktree) {
      throw new ElsyncError('WORKTREE_NOT_FOUND', 'У задачи отсутствует worktree', undefined, {
        status: 409,
      });
    }
    return job.worktree;
  }

  private async resolveCliAgentId(
    tenantId: string,
    agentKind: 'claude_cli' | 'gemini_cli',
  ): Promise<string> {
    const type = agentKind === 'gemini_cli' ? 'GEMINI_CLI' : 'CLAUDE_CLI';
    const existing = await this.prisma.cliAgent.findFirst({
      where: { tenantId, type },
      select: { id: true },
    });
    if (existing) return existing.id;

    const discoveredBin =
      agentKind === 'gemini_cli'
        ? (discoverGeminiBinary() ?? 'gemini')
        : (discoverClaudeBinary() ?? 'claude');
    const created = await this.prisma.cliAgent.create({
      data: {
        tenantId,
        type,
        binPath: discoveredBin,
        isDefault: type === 'CLAUDE_CLI',
        authMode: 'subscription_login',
      },
    });
    return created.id;
  }

  private async gitBranchExists(repoDir: string, branch: string): Promise<boolean> {
    try {
      await execFileAsync('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', branch]);
      return true;
    } catch {
      return false;
    }
  }

  private async git(cwd: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout.trim();
  }

  private async gitAndHead(cwd: string, args: readonly string[]): Promise<string> {
    await this.git(cwd, args);
    return this.git(cwd, ['rev-parse', 'HEAD']);
  }

  private async withGitLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.localGitChain;
    let releaseLocal!: () => void;
    this.localGitChain = new Promise<void>((res) => {
      releaseLocal = res;
    });
    await prev;

    const redisClient: Redis | null = this.redis.getClient();
    const lockKey = 'elsync:lock:git';
    const token = randomUUID();
    if (redisClient) {
      const deadline = Date.now() + 15_000;
      let acquired = false;
      while (Date.now() < deadline) {
        const res = await redisClient.set(lockKey, token, 'PX', 30_000, 'NX');
        if (res === 'OK') {
          acquired = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      if (!acquired) {
        releaseLocal();
        throw new ElsyncError('GIT_LOCK_TIMEOUT', 'Не удалось захватить lock:git', undefined, {
          status: 409,
        });
      }
    }

    try {
      return await fn();
    } finally {
      if (redisClient) {
        const script = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
        await redisClient.eval(script, 1, lockKey, token).catch(() => {});
      }
      releaseLocal();
    }
  }
}

function toAgentJobView(row: {
  id: string;
  tenantId: string;
  worktreeId: string | null;
  kind: string;
  status: AgentJobView['status'];
  prompt: unknown;
  cliAgentId: string;
  cliSessionId: string | null;
  nodeKey: string | null;
  summary: string | null;
  error: unknown;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}): AgentJobView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    worktreeId: row.worktreeId,
    kind: row.kind as AgentJobKind,
    status: row.status,
    prompt: AgentPromptSchema.parse(row.prompt),
    cliAgentId: row.cliAgentId,
    cliSessionId: row.cliSessionId,
    nodeKey: row.nodeKey,
    summary: row.summary,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
