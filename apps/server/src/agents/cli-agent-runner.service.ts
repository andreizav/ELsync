import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { homedir, userInfo } from 'node:os';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CLI_LOCAL_PROVIDER_TYPES, type AgentMessage } from '@elsync/shared';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CliAgent, Prisma, ProviderType } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { UsageService } from '../usage/usage.service.js';
import { AgentLogService } from './agent-log.service.js';
import { resolveLocalCliModel, withCliModelArg } from './cli-args.builder.js';

export const CLI_SPAWN_FN = Symbol('CLI_SPAWN_FN');

export type CliSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface ParsedAssistantBlock {
  type: 'text' | 'tool_use';
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

export type StreamJsonEvent =
  | { kind: 'ignore' }
  | { kind: 'invalid_json'; raw: string }
  | { kind: 'init'; sessionId: string | null; model: string | null }
  | { kind: 'assistant'; sessionId: string | null; blocks: ParsedAssistantBlock[] }
  | {
      kind: 'result';
      sessionId: string | null;
      isError: boolean;
      resultText: string | null;
      modelId: string | null;
      totalCostUsd: number | null;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    }
  | { kind: 'unknown'; eventType: string };

export interface CliRunRequest {
  tenantId: string;
  jobId: string;
  agentInstructionId?: string | null;
  routineId?: string | null;
  nodeKey?: string | null;
  cliAgent: CliAgent;
  cwd: string;
  args: readonly string[];
  apiUrl: string;
  jobToken: string;
  explicitModelId?: string | null;
  timeoutMs?: number;
  killGraceMs?: number;
}

export interface CliRunOutcome {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cliSessionId: string | null;
  summary: string | null;
  lastAssistantText: string | null;
  errorMessage: string | null;
  tokenUsageId: string | null;
}

export interface CliReadOnlyChatRequest {
  tenantId: string;
  cliAgent: CliAgent;
  cwd: string;
  args: readonly string[];
  routineId?: string | null;
  explicitModelId?: string | null;
  timeoutMs?: number;
  killGraceMs?: number;
}

export interface CliReadOnlyChatOutcome {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cliSessionId: string | null;
  replyText: string | null;
  errorMessage: string | null;
  tokenUsageId: string | null;
}

const DEFAULT_TIMEOUT_MIN = 45;
const DEFAULT_KILL_GRACE_MS = 10_000;
const MAX_STDERR_CHARS = 4_000;

function resolveOsUsername(): string {
  const fromEnv = process.env['USER']?.trim() || process.env['LOGNAME']?.trim();
  if (fromEnv) return fromEnv;
  try {
    return userInfo().username || 'elsync';
  } catch {
    return 'elsync';
  }
}

/**
 * Строгий allowlist переменных окружения дочернего CLI-процесса (§10.2, §13):
 * `ELSYNC_MASTER_KEY`, `DATABASE_URL`, `REDIS_URL`, `QDRANT_API_KEY` сюда никогда не попадают.
 * `USER` / `LOGNAME` / `TMPDIR` / `LANG` нужны Claude CLI для чтения macOS Keychain при `subscription_login`.
 */
export interface CliLocalEndpoint {
  /** Корень Anthropic-совместимого API (без `/v1`): Claude CLI сам добавляет `/v1/messages`. */
  baseUrl: string;
  authToken: string;
  modelId: string;
}

/** `http://127.0.0.1:1234/v1/` → `http://127.0.0.1:1234`. */
export function toAnthropicBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function buildCliChildEnv(params: {
  apiUrl?: string | null | undefined;
  jobToken?: string | null | undefined;
  anthropicApiKey?: string | null | undefined;
  localEndpoint?: CliLocalEndpoint | null | undefined;
}): NodeJS.ProcessEnv {
  const username = resolveOsUsername();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env['ELSYNC_CLAUDE_HOME']?.trim() || homedir(),
    USER: username,
    LOGNAME: process.env['LOGNAME']?.trim() || username,
  };
  if (process.env['TMPDIR']) {
    env['TMPDIR'] = process.env['TMPDIR'];
  }
  if (process.env['LANG']) {
    env['LANG'] = process.env['LANG'];
  }
  if (params.jobToken) {
    env['ELSYNC_JOB_TOKEN'] = params.jobToken;
  }
  if (params.apiUrl) {
    env['ELSYNC_API_URL'] = params.apiUrl;
  }
  if (params.localEndpoint) {
    const { baseUrl, authToken, modelId } = params.localEndpoint;
    env['ANTHROPIC_BASE_URL'] = baseUrl;
    env['ANTHROPIC_AUTH_TOKEN'] = authToken;
    // Фоновые вызовы CLI (заголовки, сжатие контекста) тоже идут в локальную модель.
    env['ANTHROPIC_MODEL'] = modelId;
    env['ANTHROPIC_SMALL_FAST_MODEL'] = modelId;
    env['ANTHROPIC_DEFAULT_OPUS_MODEL'] = modelId;
    env['ANTHROPIC_DEFAULT_SONNET_MODEL'] = modelId;
    env['ANTHROPIC_DEFAULT_HAIKU_MODEL'] = modelId;
    env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1';
  } else if (params.anthropicApiKey) {
    env['ANTHROPIC_API_KEY'] = params.anthropicApiKey;
  }
  return env;
}

export function resolveAgentTimeoutMs(overrideMs?: number): number {
  if (overrideMs !== undefined && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.round(overrideMs);
  }
  const rawMs = process.env['AGENT_JOB_TIMEOUT_MS']?.trim();
  if (rawMs) {
    const parsed = Number(rawMs);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  const rawMin = process.env['AGENT_JOB_TIMEOUT_MIN']?.trim();
  if (rawMin) {
    const parsedMin = Number(rawMin);
    if (Number.isFinite(parsedMin) && parsedMin > 0) {
      return Math.max(50, Math.round(parsedMin * 60_000));
    }
  }
  return DEFAULT_TIMEOUT_MIN * 60_000;
}

export function resolveKillGraceMs(overrideMs?: number): number {
  if (overrideMs !== undefined && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.round(overrideMs);
  }
  const raw = process.env['AGENT_JOB_KILL_GRACE_MS']?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return DEFAULT_KILL_GRACE_MS;
}

/**
 * Разбор одной строки `stream-json` от Claude CLI (§10.2).
 * Неизвестные типы и не-JSON строки не приводят к падению.
 */
export function parseStreamJsonLine(line: string): StreamJsonEvent {
  const trimmed = line.trim();
  if (!trimmed) return { kind: 'ignore' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: 'invalid_json', raw: trimmed.slice(0, 500) };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'unknown', eventType: typeof parsed };
  }

  const obj = parsed as Record<string, unknown>;
  const type = typeof obj['type'] === 'string' ? obj['type'] : 'unknown';

  if (type === 'system' && obj['subtype'] === 'init') {
    return {
      kind: 'init',
      sessionId: typeof obj['session_id'] === 'string' ? obj['session_id'] : null,
      model: typeof obj['model'] === 'string' ? obj['model'] : null,
    };
  }

  if (type === 'assistant') {
    const sessionId = typeof obj['session_id'] === 'string' ? obj['session_id'] : null;
    const messageObj =
      typeof obj['message'] === 'object' && obj['message'] !== null
        ? (obj['message'] as Record<string, unknown>)
        : null;
    const rawContent = messageObj?.['content'] ?? obj['content'];
    const blocks: ParsedAssistantBlock[] = [];

    if (Array.isArray(rawContent)) {
      for (const item of rawContent) {
        if (typeof item !== 'object' || item === null) continue;
        const block = item as Record<string, unknown>;
        if (block['type'] === 'text' && typeof block['text'] === 'string') {
          blocks.push({ type: 'text', text: block['text'] });
        } else if (block['type'] === 'tool_use' && typeof block['name'] === 'string') {
          blocks.push({
            type: 'tool_use',
            ...(typeof block['id'] === 'string' && { id: block['id'] }),
            name: block['name'],
            ...(block['input'] !== undefined && { input: block['input'] }),
          });
        }
      }
    } else if (typeof obj['text'] === 'string') {
      blocks.push({ type: 'text', text: obj['text'] });
    }

    return { kind: 'assistant', sessionId, blocks };
  }

  if (type === 'result') {
    const usage =
      typeof obj['usage'] === 'object' && obj['usage'] !== null
        ? (obj['usage'] as Record<string, unknown>)
        : {};
    const modelUsage =
      typeof obj['modelUsage'] === 'object' && obj['modelUsage'] !== null
        ? (obj['modelUsage'] as Record<string, unknown>)
        : null;
    const modelKeys = modelUsage ? Object.keys(modelUsage) : [];
    const modelId = modelKeys[0] ?? (typeof obj['model'] === 'string' ? obj['model'] : null);

    return {
      kind: 'result',
      sessionId: typeof obj['session_id'] === 'string' ? obj['session_id'] : null,
      isError: obj['is_error'] === true,
      resultText: typeof obj['result'] === 'string' ? obj['result'] : null,
      modelId,
      totalCostUsd:
        typeof obj['total_cost_usd'] === 'number' && Number.isFinite(obj['total_cost_usd'])
          ? obj['total_cost_usd']
          : null,
      inputTokens: nonNegInt(usage['input_tokens']),
      outputTokens: nonNegInt(usage['output_tokens']),
      cacheReadTokens: nonNegInt(usage['cache_read_input_tokens']),
      cacheWriteTokens: nonNegInt(usage['cache_creation_input_tokens']),
    };
  }

  return { kind: 'unknown', eventType: type };
}

function nonNegInt(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : 0;
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): ChildProcess {
  return spawn(command, [...args], {
    ...options,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Запускает CLI-агента в worktree с очищенным env, таймаутом SIGTERM → SIGKILL
 * и построчным разбором `stream-json` (§10.2, T08b).
 */
@Injectable()
export class CliAgentRunner {
  private readonly logger = new Logger(CliAgentRunner.name);
  private readonly spawnImpl: CliSpawnFn;

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsService,
    private readonly usage: UsageService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(CLI_SPAWN_FN) spawnImpl?: CliSpawnFn | null,
    @Optional() @Inject(AgentLogService) private readonly agentLogs?: AgentLogService,
  ) {
    this.spawnImpl = spawnImpl ?? defaultSpawn;
  }

  async run(request: CliRunRequest): Promise<CliRunOutcome> {
    const out = await this.executeCliProcess({
      tenantId: request.tenantId,
      logLabel: `job ${request.jobId}`,
      cliAgent: request.cliAgent,
      cwd: request.cwd,
      args: request.args,
      apiUrl: request.apiUrl,
      jobToken: request.jobToken,
      routineId: request.routineId ?? null,
      agentJobId: request.jobId,
      agentInstructionId: request.agentInstructionId ?? null,
      nodeKey: request.nodeKey ?? null,
      explicitModelId: request.explicitModelId ?? null,
      ...(request.timeoutMs !== undefined && { timeoutMs: request.timeoutMs }),
      ...(request.killGraceMs !== undefined && { killGraceMs: request.killGraceMs }),
      onSessionId: async (sessionId) => {
        await this.prisma.agentJob.update({
          where: { id: request.jobId },
          data: { cliSessionId: sessionId },
        });
      },
      onAssistantBlock: async (block) => {
        if (block.type === 'text' && block.text) {
          await this.appendAgentMessage(
            request.tenantId,
            request.jobId,
            request.nodeKey ?? null,
            'agent',
            'progress',
            { text: SecretScrubber.scrubString(block.text) },
          );
        } else if (block.type === 'tool_use' && block.name) {
          await this.appendAgentMessage(
            request.tenantId,
            request.jobId,
            request.nodeKey ?? null,
            'tool',
            'progress',
            {
              type: 'tool_use',
              ...(block.id !== undefined && { id: block.id }),
              name: block.name,
              ...(block.input !== undefined && {
                input: SecretScrubber.scrubValue(block.input),
              }),
            },
          );
        }
      },
      onResultSummary: async (scrubbedSummary) => {
        await this.prisma.agentJob.update({
          where: { id: request.jobId },
          data: { summary: scrubbedSummary },
        });
      },
    });
    return out;
  }

  /**
   * Read-only запуск CLI для Чата проекта (`CHAT_ONLY`, §3.7):
   * без worktree, без JOB-токена MCP и без записи в таблицы задач; сохраняет только `TokenUsage`.
   */
  async runReadOnlyChat(request: CliReadOnlyChatRequest): Promise<CliReadOnlyChatOutcome> {
    const out = await this.executeCliProcess({
      tenantId: request.tenantId,
      logLabel: 'chat_only',
      cliAgent: request.cliAgent,
      cwd: request.cwd,
      args: request.args,
      routineId: request.routineId ?? null,
      agentJobId: null,
      nodeKey: null,
      explicitModelId: request.explicitModelId ?? null,
      ...(request.timeoutMs !== undefined && { timeoutMs: request.timeoutMs }),
      ...(request.killGraceMs !== undefined && { killGraceMs: request.killGraceMs }),
    });
    return {
      ok: out.ok,
      exitCode: out.exitCode,
      signal: out.signal,
      timedOut: out.timedOut,
      cliSessionId: out.cliSessionId,
      replyText: out.summary ?? out.lastAssistantText,
      errorMessage: out.errorMessage,
      tokenUsageId: out.tokenUsageId,
    };
  }

  /** Адрес, токен и модель локального LM Studio / Ollama для `authMode = local_provider`. */
  private async resolveLocalEndpoint(
    tenantId: string,
    cliAgent: CliAgent,
    explicitModelId: string | null,
  ): Promise<{ endpoint: CliLocalEndpoint; providerType: ProviderType } | { error: string }> {
    if (!cliAgent.localProviderId || !cliAgent.localModelId) {
      return { error: 'Для режима «Локальная модель» у CLI-агента не выбраны провайдер и модель' };
    }
    const provider = await this.prisma.aiProvider.findFirst({
      where: { id: cliAgent.localProviderId, tenantId },
      select: { type: true, baseUrl: true, enabled: true, secretId: true },
    });
    const allowed: readonly ProviderType[] = CLI_LOCAL_PROVIDER_TYPES;
    if (!provider || !allowed.includes(provider.type) || !provider.baseUrl) {
      return { error: 'Локальный провайдер CLI-агента не найден или без адреса' };
    }
    if (!provider.enabled) {
      return { error: 'Локальный провайдер CLI-агента выключен' };
    }
    const authToken = provider.secretId
      ? (await this.secrets.reveal(tenantId, provider.secretId)).reveal()
      : 'local';
    return {
      providerType: provider.type,
      endpoint: {
        baseUrl: toAnthropicBaseUrl(provider.baseUrl),
        authToken,
        modelId: resolveLocalCliModel(explicitModelId, cliAgent.localModelId),
      },
    };
  }

  private async executeCliProcess(params: {
    tenantId: string;
    logLabel: string;
    cliAgent: CliAgent;
    cwd: string;
    args: readonly string[];
    apiUrl?: string | null;
    jobToken?: string | null;
    routineId: string | null;
    agentJobId: string | null;
    agentInstructionId?: string | null;
    nodeKey: string | null;
    explicitModelId: string | null;
    timeoutMs?: number;
    killGraceMs?: number;
    onSessionId?: (sessionId: string) => Promise<void>;
    onAssistantBlock?: (block: ParsedAssistantBlock) => Promise<void>;
    onResultSummary?: (summary: string) => Promise<void>;
  }): Promise<CliRunOutcome> {
    let anthropicApiKey: string | null = null;
    if (params.cliAgent.authMode === 'api_key') {
      if (!params.cliAgent.secretId) {
        return {
          ok: false,
          exitCode: null,
          signal: null,
          timedOut: false,
          cliSessionId: null,
          summary: null,
          lastAssistantText: null,
          errorMessage: 'Для режима api_key у CLI-агента не выбран secretId',
          tokenUsageId: null,
        };
      }
      const revealed = await this.secrets.reveal(params.tenantId, params.cliAgent.secretId);
      anthropicApiKey = revealed.reveal();
    }

    let args = params.args;
    let explicitModelId = params.explicitModelId;
    let localEndpoint: CliLocalEndpoint | null = null;
    let usageProvider: ProviderType =
      params.cliAgent.type === 'GEMINI_CLI' ? 'GEMINI' : 'ANTHROPIC';
    if (params.cliAgent.authMode === 'local_provider') {
      const local = await this.resolveLocalEndpoint(
        params.tenantId,
        params.cliAgent,
        explicitModelId,
      );
      if ('error' in local) {
        return {
          ok: false,
          exitCode: null,
          signal: null,
          timedOut: false,
          cliSessionId: null,
          summary: null,
          lastAssistantText: null,
          errorMessage: local.error,
          tokenUsageId: null,
        };
      }
      localEndpoint = local.endpoint;
      usageProvider = local.providerType;
      explicitModelId = local.endpoint.modelId;
      args = withCliModelArg(args, local.endpoint.modelId);
    }

    const childEnv = buildCliChildEnv({
      apiUrl: params.apiUrl,
      jobToken: params.jobToken,
      anthropicApiKey,
      localEndpoint,
    });

    const timeoutMs = resolveAgentTimeoutMs(params.timeoutMs);
    const killGraceMs = resolveKillGraceMs(params.killGraceMs);

    const child = this.spawnImpl(params.cliAgent.binPath, args, {
      cwd: params.cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let cliSessionId: string | null = null;
    let initModel: string | null = null;
    let summary: string | null = null;
    let lastAssistantText: string | null = null;
    let resultIsError = false;
    let resultErrorText: string | null = null;
    let tokenUsageId: string | null = null;

    let stdoutBuffer = '';
    let stderrTail = '';
    let timedOut = false;
    let closed = false;
    let spawnErrorMsg: string | null = null;
    let lineChain: Promise<void> = Promise.resolve();

    const recordSessionId = async (sessionId: string | null): Promise<void> => {
      if (!sessionId || cliSessionId) return;
      cliSessionId = sessionId;
      await params.onSessionId?.(sessionId);
    };

    const handleLine = async (line: string): Promise<void> => {
      const event = parseStreamJsonLine(line);
      switch (event.kind) {
        case 'ignore':
          return;
        case 'invalid_json':
          this.logger.debug(`Не-JSON строка stdout CLI (${params.logLabel}): ${event.raw}`);
          return;
        case 'unknown':
          this.logger.debug(
            `Неизвестное событие stream-json "${event.eventType}" (${params.logLabel})`,
          );
          return;
        case 'init': {
          if (event.model) initModel = event.model;
          if (event.sessionId) {
            cliSessionId = event.sessionId;
            await params.onSessionId?.(event.sessionId);
          }
          return;
        }
        case 'assistant': {
          await recordSessionId(event.sessionId);
          for (const block of event.blocks) {
            if (block.type === 'text' && block.text) {
              lastAssistantText = SecretScrubber.scrubString(block.text);
            }
            await params.onAssistantBlock?.(block);
          }
          return;
        }
        case 'result': {
          await recordSessionId(event.sessionId);
          if (event.resultText !== null) {
            const scrubbed = SecretScrubber.scrubString(event.resultText);
            summary = scrubbed;
            if (event.isError) {
              resultErrorText = scrubbed;
            }
            await params.onResultSummary?.(scrubbed);
          }
          if (event.isError) {
            resultIsError = true;
          }

          const provider = usageProvider;
          const source = params.cliAgent.type === 'GEMINI_CLI' ? 'gemini_cli' : 'claude_cli';
          const modelId = event.modelId ?? explicitModelId ?? initModel ?? 'claude-cli-default';
          // Локальная модель бесплатна: «стоимость» из прайса Claude CLI к ней не относится.
          const costUsd = localEndpoint ? 0 : event.totalCostUsd;
          const costSource = costUsd !== null ? 'reported' : 'unknown';

          const usageRow = await this.usage.recordReportedUsage({
            tenantId: params.tenantId,
            provider,
            modelId,
            source,
            routineId: params.routineId,
            agentJobId: params.agentJobId,
            agentInstructionId: params.agentInstructionId ?? null,
            tier: params.agentJobId ? (localEndpoint ? 1 : 3) : null,
            nodeKey: params.nodeKey,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            cacheReadTokens: event.cacheReadTokens,
            cacheWriteTokens: event.cacheWriteTokens,
            costUsd,
            costSource,
          });
          tokenUsageId = usageRow.id;
          return;
        }
      }
    };

    const enqueueLine = (line: string): void => {
      lineChain = lineChain
        .then(async () => {
          if (params.agentJobId && this.agentLogs && line.trim().length > 0) {
            await this.agentLogs.append(params.agentJobId, `[stdout] ${line}`);
          }
          await handleLine(line);
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Ошибка обработки stream-json для ${params.logLabel}: ${describeError(err)}`,
          );
        });
    };

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let nl = stdoutBuffer.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuffer.slice(0, nl);
        stdoutBuffer = stdoutBuffer.slice(nl + 1);
        enqueueLine(line);
        nl = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrTail = (stderrTail + text).slice(-MAX_STDERR_CHARS);
      if (params.agentJobId && this.agentLogs && text.trim().length > 0) {
        lineChain = lineChain
          .then(() => this.agentLogs?.append(params.agentJobId ?? '', `[stderr] ${text.trim()}`))
          .catch(() => {});
      }
    });

    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const timeoutTimer = setTimeout(() => {
      if (closed) return;
      timedOut = true;
      this.logger.warn(`Таймаут CLI (${params.logLabel}, ${timeoutMs} ms), отправляю SIGTERM`);
      child.kill('SIGTERM');
      graceTimer = setTimeout(() => {
        if (!closed) {
          this.logger.warn(`CLI (${params.logLabel}) не завершился после SIGTERM, шлю SIGKILL`);
          child.kill('SIGKILL');
        }
      }, killGraceMs);
      graceTimer.unref();
    }, timeoutMs);
    timeoutTimer.unref();

    const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        let settled = false;
        const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
          if (settled) return;
          settled = true;
          closed = true;
          clearTimeout(timeoutTimer);
          if (graceTimer) {
            clearTimeout(graceTimer);
            graceTimer = null;
          }
          resolve({ code, signal });
        };

        child.on('error', (error) => {
          spawnErrorMsg = SecretScrubber.scrubString(describeError(error));
          finish(null, null);
        });

        child.on('close', (code, signal) => {
          finish(code, signal);
        });
      },
    );

    if (stdoutBuffer.trim().length > 0) {
      enqueueLine(stdoutBuffer);
      stdoutBuffer = '';
    }
    await lineChain;
    if (params.agentJobId && this.agentLogs) {
      await this.agentLogs.close(params.agentJobId).catch(() => {});
    }

    const ok = !timedOut && spawnErrorMsg === null && exitResult.code === 0 && !resultIsError;

    let errorMessage: string | null = null;
    if (!ok) {
      if (timedOut) {
        errorMessage = `Превышен таймаут выполнения CLI (${timeoutMs} ms)`;
      } else if (spawnErrorMsg) {
        errorMessage = spawnErrorMsg;
      } else if (resultErrorText) {
        errorMessage = resultErrorText;
      } else {
        const cleanStderr = SecretScrubber.scrubString(stderrTail.trim());
        errorMessage =
          cleanStderr ||
          `CLI завершился с кодом ${String(exitResult.code)}${
            exitResult.signal ? ` (${exitResult.signal})` : ''
          }`;
      }
    }

    return {
      ok,
      exitCode: exitResult.code,
      signal: exitResult.signal,
      timedOut,
      cliSessionId,
      summary,
      lastAssistantText,
      errorMessage,
      tokenUsageId,
    };
  }

  private async appendAgentMessage(
    tenantId: string,
    jobId: string,
    nodeKey: string | null,
    role: AgentMessage['role'],
    kind: AgentMessage['kind'],
    content: unknown,
  ): Promise<void> {
    const row = await this.prisma.agentMessage.create({
      data: {
        tenantId,
        jobId,
        nodeKey,
        role,
        kind,
        content: content as Prisma.InputJsonValue,
      },
    });
    const dto: AgentMessage = {
      id: row.id,
      jobId: row.jobId,
      ...(row.nodeKey !== null && { nodeId: row.nodeKey }),
      role: row.role as AgentMessage['role'],
      kind: row.kind as AgentMessage['kind'],
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    };
    this.realtime.publish(tenantId, 'agent.message', dto, { jobId });
  }
}
