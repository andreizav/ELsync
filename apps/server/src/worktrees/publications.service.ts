import { execFile } from 'node:child_process';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import {
  AgentPromptSchema,
  agentJobKindToV3,
  type AgentJobKindV3,
  type PublicationView,
  type RevertPublicationResponse,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { WorktreeService } from './worktree.service.js';

const execFileAsync = promisify(execFile);

const PUBLICATIONS_LIMIT = 200;

type PublicationRow = {
  id: string;
  kind: PublicationView['kind'];
  slug: string;
  branch: string;
  mergeCommit: string | null;
  mergedAt: Date | null;
  removedAt: Date | null;
  createdAt: Date;
  revertCommit: string | null;
  revertedAt: Date | null;
  agentJobs: Array<{ id: string; kind: string; prompt: unknown }>;
};

/** Первая строка промпта задачи — имя публикации; без задачи — slug ветки. */
export function publicationTitle(prompt: unknown, fallback: string): string {
  const parsed = AgentPromptSchema.safeParse(prompt);
  const line = parsed.success ? (parsed.data.text.trim().split('\n')[0]?.trim() ?? '') : '';
  if (!line) return fallback;
  return line.length > 140 ? `${line.slice(0, 137)}…` : line;
}

function jobKindOf(kind: string | undefined): AgentJobKindV3 | null {
  if (!kind) return null;
  const parsed = AgentPromptSchema.shape.kind.safeParse(kind);
  return parsed.success ? agentJobKindToV3(parsed.data) : null;
}

export function toPublicationView(row: PublicationRow): PublicationView | null {
  if (!row.mergeCommit) return null;
  const job = row.agentJobs[0];
  return {
    id: row.id,
    jobId: job?.id ?? null,
    kind: row.kind,
    jobKind: jobKindOf(job?.kind),
    branch: row.branch,
    title: publicationTitle(job?.prompt, row.slug),
    mergeCommit: row.mergeCommit,
    publishedAt: (row.mergedAt ?? row.removedAt ?? row.createdAt).toISOString(),
    revertCommit: row.revertCommit,
    revertedAt: row.revertedAt?.toISOString() ?? null,
  };
}

/**
 * Публикации — ветки worktree, влитые в `main` (§10.6). Откат безопасен: revert-коммит
 * собирается во временном worktree от `main`, проходит гейты (build, typecheck, test) и только
 * потом вливается `merge --no-ff`; история не переписывается, откат можно откатить. Конфликт
 * или красные гейты — `main` не меняется.
 */
@Injectable()
export class PublicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worktrees: WorktreeService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  async list(tenantId: string): Promise<PublicationView[]> {
    const rows = await this.prisma.worktree.findMany({
      where: { tenantId, status: 'MERGED', mergeCommit: { not: null } },
      orderBy: [{ mergedAt: { sort: 'desc', nulls: 'last' } }, { removedAt: 'desc' }],
      take: PUBLICATIONS_LIMIT,
      select: PUBLICATION_SELECT,
    });
    return rows.map(toPublicationView).filter((v): v is PublicationView => v !== null);
  }

  async revert(
    tenantId: string,
    id: string,
    actor: AuditActor,
  ): Promise<RevertPublicationResponse> {
    return this.worktrees.runExclusive(() => this.revertUnderLock(tenantId, id, actor));
  }

  private async revertUnderLock(
    tenantId: string,
    id: string,
    actor: AuditActor,
  ): Promise<RevertPublicationResponse> {
    const row = await this.prisma.worktree.findFirst({
      where: { id, tenantId, status: 'MERGED' },
      select: PUBLICATION_SELECT,
    });
    const view = row ? toPublicationView(row) : null;
    if (!row || !view) {
      throw new ElsyncError(
        'PUBLICATION_NOT_FOUND',
        'Публикация не найдена',
        { id },
        { status: 404 },
      );
    }
    if (view.revertCommit) {
      throw new ElsyncError(
        'PUBLICATION_ALREADY_REVERTED',
        'Публикация уже откачена',
        { id, revertCommit: view.revertCommit },
        { status: 409 },
      );
    }

    const repo = await realpath(this.worktrees.resolveRepoDir());
    const mergeCommit = view.mergeCommit;
    const inMain = await git(repo, ['merge-base', '--is-ancestor', mergeCommit, 'main'])
      .then(() => true)
      .catch(() => false);
    if (!inMain) {
      throw new ElsyncError(
        'PUBLICATION_NOT_IN_MAIN',
        'Коммит публикации не найден в main',
        { id, mergeCommit },
        { status: 409 },
      );
    }
    const parents =
      (await git(repo, ['rev-list', '--parents', '-n', '1', mergeCommit]))
        .split(/\s+/)
        .filter(Boolean).length - 1;
    const mainHead = await git(repo, ['rev-parse', 'main']);

    const short = mergeCommit.slice(0, 7);
    const branch = `revert/${row.slug}-${short}`;
    const worktreesDir = this.worktrees.resolveWorktreesDir();
    await mkdir(worktreesDir, { recursive: true });
    const wtPath = path.join(await realpath(worktreesDir), `revert-${row.slug}-${short}`);
    // Хвосты прошлой неудачной попытки.
    await this.worktrees.removeGitWorktree(wtPath, branch);
    await git(repo, ['worktree', 'add', '-b', branch, wtPath, 'main']);

    let revertCommit: string;
    try {
      try {
        await git(wtPath, [
          'revert',
          ...(parents > 1 ? ['-m', '1'] : []),
          '--no-edit',
          mergeCommit,
        ]);
      } catch (error) {
        await git(wtPath, ['revert', '--abort']).catch(() => {});
        throw new ElsyncError(
          'PUBLICATION_REVERT_CONFLICT',
          'Откат конфликтует с более поздними изменениями main — main не изменён',
          { id, mergeCommit, reason: describeError(error).slice(-1000) },
          { status: 409 },
        );
      }

      const deps = await this.worktrees.ensureWorktreeDependencies(wtPath);
      if (deps && !deps.ok) {
        throw new ElsyncError(
          'PUBLICATION_REVERT_GATES_FAILED',
          'Не удалось установить зависимости для проверки отката — main не изменён',
          { id, install: deps },
          { status: 409 },
        );
      }
      const gates = await this.worktrees.runFullGates(wtPath, mainHead);
      if (!gates.build.ok || !gates.typecheck.ok || !gates.test.ok) {
        throw new ElsyncError(
          'PUBLICATION_REVERT_GATES_FAILED',
          'После отката не проходят проверки (build / typecheck / test) — main не изменён',
          { id, gates },
          { status: 409 },
        );
      }

      await git(repo, ['checkout', 'main']);
      await git(repo, [
        'merge',
        '--no-ff',
        branch,
        '-m',
        `revert: ${view.title} [elsync-publication:${id}]`,
      ]);
      revertCommit = await git(repo, ['rev-parse', 'HEAD']);
    } finally {
      await this.worktrees.removeGitWorktree(wtPath, branch);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.worktree.update({
        where: { id },
        data: { revertCommit, revertedAt: new Date() },
        select: PUBLICATION_SELECT,
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'publication.revert',
          target: `worktree:${id}`,
          details: { mergeCommit, revertCommit, branch: row.branch },
        },
        tx,
      );
      return saved;
    });
    this.realtime.publish(tenantId, 'server.restarting', { reason: 'publish', etaSec: 5 });

    const publication = toPublicationView(updated);
    if (!publication) {
      throw new ElsyncError(
        'PUBLICATION_NOT_FOUND',
        'Публикация не найдена',
        { id },
        { status: 404 },
      );
    }
    if (publication.jobId) {
      await this.worktrees.emitInstructionViewForJob(tenantId, publication.jobId);
    }
    return { publication, revertCommit };
  }
}

const PUBLICATION_SELECT = {
  id: true,
  kind: true,
  slug: true,
  branch: true,
  mergeCommit: true,
  mergedAt: true,
  removedAt: true,
  createdAt: true,
  revertCommit: true,
  revertedAt: true,
  agentJobs: {
    select: { id: true, kind: true, prompt: true },
    orderBy: { createdAt: 'asc' as const },
    take: 1,
  },
} as const;

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}
