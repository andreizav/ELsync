import { execFile, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describeError } from '../common/timeout.js';
import { SecretScrubber } from '../security/secret-scrubber.js';

const execFileAsync = promisify(execFile);

export const PREVIEW_COMMAND_RUNNER = Symbol('PREVIEW_COMMAND_RUNNER');
export const PREVIEW_SPAWN_FN = Symbol('PREVIEW_SPAWN_FN');
export const PREVIEW_CONFIG = Symbol('PREVIEW_CONFIG');

export interface PreviewModuleConfig {
  previewMode?: boolean;
  portMin?: number;
  portMax?: number;
  healthIntervalMs?: number;
  healthTimeoutMs?: number;
  startupTimeoutMs?: number;
  tokenTtlSec?: number;
  runTimeoutMs?: number;
}

export interface PreviewBuildPlan {
  needsWebBuild: boolean;
  changedFiles: string[];
}

export interface PreviewCommandInput {
  cwd: string;
  command: string;
  args: readonly string[];
  phase: 'build' | 'web_build';
  jobId: string;
  baseCommit: string;
}

export interface PreviewCommandResult {
  ok: boolean;
  message?: string;
}

export interface PreviewCommandRunner {
  run(input: PreviewCommandInput): Promise<PreviewCommandResult>;
}

export interface PreviewSpawnInput {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  jobId: string;
  port: number;
  hasWebBuild: boolean;
}

export type PreviewSpawnFn = (input: PreviewSpawnInput) => ChildProcess;

export function isPreviewMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['ELSYNC_MODE']?.trim() === 'preview';
}

export function previewQueuePrefix(jobId: string): string {
  return `preview:${jobId}`;
}

/**
 * Определяет набор сборки превью по списку изменённых файлов из `git diff --name-only <baseCommit>...HEAD`.
 * Web пересобирается с `--base-href /preview/<jobId>/`, только если затронуты `apps/web/**` или `packages/shared/**` (§10.5).
 */
export function detectPreviewBuildPlan(changedFiles: readonly string[]): PreviewBuildPlan {
  const normalized = changedFiles
    .map((file) => file.trim().replaceAll('\\', '/'))
    .filter((file) => file.length > 0);

  const needsWebBuild = normalized.some(
    (file) =>
      file === 'apps/web' ||
      file.startsWith('apps/web/') ||
      file === 'packages/shared' ||
      file.startsWith('packages/shared/'),
  );

  return { needsWebBuild, changedFiles: normalized };
}

const PASSTHROUGH_ENV_KEYS = [
  'PATH',
  'HOME',
  'NODE_ENV',
  'DATABASE_URL',
  'REDIS_URL',
  'QDRANT_URL',
  'QDRANT_API_KEY',
  'AI_WORKER_URL',
  'AI_WORKER_TOKEN',
  'ELSYNC_MASTER_KEY',
  'ELSYNC_MASTER_KEY_PREVIOUS',
  'ELSYNC_MASTER_KEY_VERSION',
  'ELSYNC_ARTIFACTS_DIR',
  'ELSYNC_FS_ROOTS',
  'ELSYNC_WORKTREES_DIR',
  'ELSYNC_GIT_COMMIT',
  'LOG_LEVEL',
  'ENGINE_CONCURRENCY',
  'ITEM_CONCURRENCY',
  'ENGINE_RETRY_DELAYS_MS',
  'ENGINE_MAX_ATTEMPTS',
] as const;

export function buildPreviewChildEnv(params: {
  jobId: string;
  port: number;
  worktreePath: string;
  hasWebBuild: boolean;
  parentEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const src = params.parentEnv ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ELSYNC_MODE: 'preview',
    PREVIEW_JOB_ID: params.jobId,
    PREVIEW_HAS_WEB_BUILD: params.hasWebBuild ? '1' : '0',
    PORT: String(params.port),
    HOST: '127.0.0.1',
    ELSYNC_BIND_HOST: '127.0.0.1',
    BULLMQ_PREFIX: previewQueuePrefix(params.jobId),
    ELSYNC_REPO_DIR: params.worktreePath,
  };

  for (const key of PASSTHROUGH_ENV_KEYS) {
    const val = src[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  if (!env['PATH']) {
    env['PATH'] = '/usr/local/bin:/usr/bin:/bin';
  }
  return env;
}

export function previewServerEntryPath(worktreePath: string): string {
  return path.join(worktreePath, 'apps', 'server', 'dist', 'main.js');
}

export function createDefaultPreviewCommandRunner(): PreviewCommandRunner {
  return {
    async run(input: PreviewCommandInput): Promise<PreviewCommandResult> {
      try {
        await execFileAsync(input.command, [...input.args], {
          cwd: input.cwd,
          timeout: 300_000,
          maxBuffer: 10 * 1024 * 1024,
        });
        return { ok: true };
      } catch (error) {
        const stderr =
          typeof (error as { stderr?: unknown }).stderr === 'string'
            ? (error as { stderr: string }).stderr
            : describeError(error);
        return {
          ok: false,
          message: SecretScrubber.scrubString(stderr).slice(-2000),
        };
      }
    },
  };
}

export function defaultPreviewSpawn(input: PreviewSpawnInput): ChildProcess {
  return spawn(input.command, [...input.args], {
    cwd: input.cwd,
    env: input.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
