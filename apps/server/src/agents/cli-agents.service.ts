import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CLI_LOCAL_PROVIDER_TYPES,
  CliChatAccessSchema,
  DEFAULT_CLI_CHAT_ACCESS,
  isChatWorkAllowed,
  type CliChatAccess,
  type CliAgentCheckResult,
  type CliAgentView,
  type CliAuthMode,
  type PatchCliAgentRequest,
  type ProviderModelInfo,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma, type CliAgent, type CliAgentType } from '../generated/prisma/client.js';
import {
  SECRET_META_SELECT,
  toSecretMeta,
  type SecretMetaRow,
} from '../secrets/secrets.service.js';
import { SecretScrubber } from '../security/secret-scrubber.js';

const execFileAsync = promisify(execFile);

export const CLI_VERSION_EXEC = Symbol('CLI_VERSION_EXEC');

export type CliVersionExecutor = (
  binPath: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeout: number },
) => Promise<{ stdout: string; stderr: string }>;

type CliAgentWithSecret = CliAgent & { secret: SecretMetaRow | null };

const CLI_AGENT_INCLUDE = {
  secret: { select: SECRET_META_SELECT },
} as const;

const VERSION_CHECK_TIMEOUT_MS = 10_000;
const CLI_MODELS_CACHE_TTL_MS = 60_000;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * Разбирает табличный вывод `agy models` (`<id>\t<displayName>` или 2+ пробела между колонками).
 * Спиннеры/прогресс (`\r⠋ Fetching...`) и ANSI-коды отбрасываются.
 */
export function parseAgyModelsOutput(raw: string): ProviderModelInfo[] {
  const seen = new Set<string>();
  const models: ProviderModelInfo[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const afterCarriage = rawLine.includes('\r') ? (rawLine.split('\r').at(-1) ?? '') : rawLine;
    const cleaned = afterCarriage.replace(ANSI_ESCAPE_RE, '').trim();
    if (!cleaned) continue;
    const match = /^([a-z0-9][a-z0-9._-]*)(?:\t+|\s{2,})(.+)$/i.exec(cleaned);
    if (!match?.[1] || !match[2]) continue;
    const id = match[1].trim();
    const displayName = match[2].trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, displayName });
  }
  return models;
}

interface ClaudeCatalogModelRaw {
  id?: unknown;
  name?: unknown;
  section?: unknown;
  runtime?: { max_input_tokens?: unknown } | null;
}

/**
 * Читает живой каталог моделей Claude Code CLI из `<claudeHome>/.claude/cache/model-catalog/*.json`
 * (самый свежий файл по `fetchedAt` / `mtimeMs`). Секция `main` идёт первой, затем `overflow`.
 */
export async function readClaudeModelCatalog(claudeHomeDir: string): Promise<ProviderModelInfo[]> {
  // Claude CLI хранит каталог в `~/.claude/cache/model-catalog` (или `<ELSYNC_CLAUDE_HOME>/.claude/...`).
  const candidates = [
    path.join(claudeHomeDir, '.claude', 'cache', 'model-catalog'),
    path.join(claudeHomeDir, 'cache', 'model-catalog'),
  ];
  let catalogDir: string | null = null;
  for (const dir of candidates) {
    try {
      if ((await stat(dir)).isDirectory()) {
        catalogDir = dir;
        break;
      }
    } catch {
      // проверяем следующий путь
    }
  }
  if (!catalogDir) return [];

  let entries: string[];
  try {
    entries = (await readdir(catalogDir)).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  if (entries.length === 0) return [];

  let bestScore = -1;
  let bestModels: ClaudeCatalogModelRaw[] = [];
  for (const file of entries) {
    const fullPath = path.join(catalogDir, file);
    try {
      const [content, st] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
      const parsed = JSON.parse(content) as {
        fetchedAt?: unknown;
        catalog?: { config?: { models?: unknown } };
      };
      const rawModels = parsed?.catalog?.config?.models;
      if (!Array.isArray(rawModels) || rawModels.length === 0) continue;
      const score =
        typeof parsed.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)
          ? parsed.fetchedAt
          : st.mtimeMs;
      if (score > bestScore) {
        bestScore = score;
        bestModels = rawModels as ClaudeCatalogModelRaw[];
      }
    } catch {
      // битый файл кэша пропускается
    }
  }

  const ordered = [
    ...bestModels.filter((m) => m.section === 'main'),
    ...bestModels.filter((m) => m.section !== 'main'),
  ];
  const seen = new Set<string>();
  const out: ProviderModelInfo[] = [];
  for (const item of ordered) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : id;
    const maxInput = item.runtime?.max_input_tokens;
    out.push({
      id,
      displayName,
      ...(typeof maxInput === 'number' &&
        Number.isFinite(maxInput) &&
        maxInput > 0 && { contextWindow: Math.trunc(maxInput) }),
    });
  }
  return out;
}

/**
 * Ищет исполняемый файл `name` на `PATH` без запуска оболочки. Каталог разворачивается в реальный
 * путь: у fnm `PATH` указывает во временный `fnm_multishells/<pid>/bin`, который исчезает вместе
 * с оболочкой, — в БД сохраняется постоянный `.../node-versions/<v>/installation/bin/<name>`.
 */
export function discoverCliBinary(
  name: string,
  pathEnv: string | undefined = process.env['PATH'],
): string | null {
  if (!pathEnv) return null;
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = path.join(trimmed, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isFile()) continue;
      const stable = path.join(realpathSync(trimmed), name);
      accessSync(stable, constants.X_OK);
      return stable;
    } catch {
      // Переходим к следующему каталогу PATH
    }
  }
  return null;
}

function defaultCliSearchPath(): string {
  const base = process.env['PATH'] ?? '';
  const localBin = path.join(homedir(), '.local', 'bin');
  return base ? `${base}${path.delimiter}${localBin}` : localBin;
}

export function discoverClaudeBinary(
  pathEnv: string | undefined = defaultCliSearchPath(),
): string | null {
  return discoverCliBinary('claude', pathEnv);
}

/** Antigravity CLI (`agy`) — официальная замена устаревшего `@google/gemini-cli` для входа Google. */
export function discoverAgyBinary(
  pathEnv: string | undefined = defaultCliSearchPath(),
): string | null {
  return discoverCliBinary('agy', pathEnv);
}

/** Распознаёт бинарь Antigravity CLI (`agy`, `fake-agy*`) в отличие от legacy `gemini`. */
export function isAgyBinary(binPath: string): boolean {
  const base = path.basename(binPath).toLowerCase();
  return base === 'agy' || base.startsWith('agy.') || base.startsWith('fake-agy');
}

/**
 * V3-11c: обнаружение Gemini CLI на `PATH` — сначала Antigravity CLI (`agy`), затем legacy
 * `@google/gemini-cli` (`gemini`).
 */
export function discoverGeminiBinary(
  pathEnv: string | undefined = defaultCliSearchPath(),
): string | null {
  return discoverAgyBinary(pathEnv) ?? discoverCliBinary('gemini', pathEnv);
}

const CLI_BINARY_DISCOVERY: Record<CliAgentType, () => string | null> = {
  CLAUDE_CLI: () => discoverClaudeBinary(),
  GEMINI_CLI: () => discoverGeminiBinary(),
};

export function extractCliVersion(output: string): string | null {
  const cleaned = output.trim();
  if (!cleaned) return null;
  const semverMatch = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(cleaned);
  if (semverMatch?.[1]) return semverMatch[1];
  const firstLine = cleaned.split(/\r?\n/)[0]?.trim();
  return firstLine || null;
}

export function toCliAuthMode(raw: string): CliAuthMode {
  return raw === 'api_key' || raw === 'local_provider' ? raw : 'subscription_login';
}

export function toCliAgentView(row: CliAgentWithSecret): CliAgentView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    type: row.type,
    binPath: row.binPath,
    version: row.version,
    isDefault: row.isDefault,
    authMode: toCliAuthMode(row.authMode),
    secretId: row.secretId,
    secret: row.secret ? toSecretMeta(row.secret) : null,
    localProviderId: row.localProviderId,
    localModelId: row.localModelId,
    lastCheckAt: row.lastCheckAt?.toISOString() ?? null,
    lastCheckOk: row.lastCheckOk,
    lastCheckOutput: row.lastCheckOutput,
    chatAccess: toCliChatAccess(row.chatAccess),
  };
}

/** Колонка `cli_agents.chat_access` → права моделей; пусто или повреждено — права по умолчанию. */
export function toCliChatAccess(raw: unknown): CliChatAccess {
  const parsed = CliChatAccessSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_CLI_CHAT_ACCESS;
}

/**
 * Управление CLI-агентами (`Claude Code`, `Gemini CLI`, §8.2, §10.2, T08b):
 * обнаружение `claude` на PATH, проверка `--version`, настройка `binPath` / `authMode` / `isDefault`.
 */
@Injectable()
export class CliAgentsService {
  private readonly execVersion: CliVersionExecutor;
  private readonly modelsCache = new Map<
    string,
    { expiresAt: number; models: ProviderModelInfo[] }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() @Inject(CLI_VERSION_EXEC) execVersion?: CliVersionExecutor | null,
  ) {
    this.execVersion =
      execVersion ??
      ((binPath, args, options) =>
        execFileAsync(binPath, [...args], {
          env: options.env,
          timeout: options.timeout,
          maxBuffer: 1024 * 1024,
        }));
  }

  /** Claude CLI и Gemini CLI, найденные на `PATH`, регистрируются автоматически (по одному на тип). */
  async ensureDiscovered(tenantId: string): Promise<void> {
    for (const type of ['CLAUDE_CLI', 'GEMINI_CLI'] as const) {
      await this.ensureTypeDiscovered(tenantId, type);
    }
  }

  /** @deprecated V3-11c — используйте `ensureDiscovered`. */
  async ensureClaudeDiscovered(tenantId: string): Promise<void> {
    await this.ensureTypeDiscovered(tenantId, 'CLAUDE_CLI');
  }

  private async ensureTypeDiscovered(tenantId: string, type: CliAgentType): Promise<void> {
    const existing = await this.prisma.cliAgent.findFirst({
      where: { tenantId, type },
      select: { id: true, binPath: true, authMode: true },
    });
    if (existing) {
      // Legacy `@google/gemini-cli` (`gemini`) отключён Google для `subscription_login` в пользу
      // Antigravity CLI (`agy`): если запись указывает на старый `gemini`, автоматически переводим
      // на установленный `agy` (не трогая кастомные пути/фикстуры вроде `fake-gemini.mjs`).
      if (
        type === 'GEMINI_CLI' &&
        existing.authMode === 'subscription_login' &&
        path.basename(existing.binPath).toLowerCase() === 'gemini'
      ) {
        const agyPath = discoverAgyBinary();
        if (agyPath && agyPath !== existing.binPath) {
          await this.prisma.cliAgent.update({
            where: { id: existing.id },
            data: {
              binPath: agyPath,
              version: null,
              lastCheckAt: null,
              lastCheckOk: null,
              lastCheckOutput: null,
            },
          });
        }
      }
      return;
    }

    const discovered = CLI_BINARY_DISCOVERY[type]();
    if (!discovered) return;

    const hasDefault =
      (await this.prisma.cliAgent.count({ where: { tenantId, isDefault: true } })) > 0;

    await this.prisma.cliAgent.create({
      data: {
        tenantId,
        type,
        binPath: discovered,
        isDefault: type === 'CLAUDE_CLI' && !hasDefault,
        authMode: 'subscription_login',
      },
    });
  }

  async list(tenantId: string): Promise<CliAgentView[]> {
    await this.ensureDiscovered(tenantId);
    const rows = await this.prisma.cliAgent.findMany({
      where: { tenantId },
      include: CLI_AGENT_INCLUDE,
      orderBy: [{ isDefault: 'desc' }, { type: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toCliAgentView);
  }

  async check(tenantId: string, id: string, actor: AuditActor): Promise<CliAgentCheckResult> {
    const row = await this.prisma.cliAgent.findFirst({
      where: { id, tenantId },
    });
    if (!row) {
      throw new ElsyncError('CLI_AGENT_NOT_FOUND', 'CLI-агент не найден', { id }, { status: 404 });
    }

    const safeEnv: NodeJS.ProcessEnv = {
      PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: process.env['ELSYNC_CLAUDE_HOME']?.trim() || homedir(),
    };

    const checkedAt = new Date();
    let ok = false;
    let output: string | null = null;
    let version: string | null = null;

    try {
      const res = await this.execVersion(row.binPath, ['--version'], {
        env: safeEnv,
        timeout: VERSION_CHECK_TIMEOUT_MS,
      });
      const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
      output = combined ? SecretScrubber.scrubString(combined).slice(0, 2000) : null;
      version = output ? extractCliVersion(output) : null;
      ok = true;
    } catch (error) {
      const errObj = error as { stdout?: unknown; stderr?: unknown };
      const stderr = typeof errObj.stderr === 'string' ? errObj.stderr : '';
      const stdout = typeof errObj.stdout === 'string' ? errObj.stdout : '';
      const combined = `${stdout}\n${stderr}\n${describeError(error)}`.trim();
      output = SecretScrubber.scrubString(combined).slice(0, 2000);
      ok = false;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.cliAgent.update({
        where: { id: row.id },
        data: {
          version: ok ? version : row.version,
          lastCheckAt: checkedAt,
          lastCheckOk: ok,
          lastCheckOutput: output,
        },
        include: CLI_AGENT_INCLUDE,
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'cli_agent.check',
          target: `cli_agent:${row.id}`,
          details: { type: row.type, ok, ...(version && { version }) },
        },
        tx,
      );
      return saved;
    });

    this.invalidateModelsCache(row.id);

    return {
      ok,
      checkedAt: checkedAt.toISOString(),
      version: updated.version,
      output,
      agent: toCliAgentView(updated),
    };
  }

  /**
   * Реально доступные модели конкретного CLI-агента (`GET /api/v1/cli-agents/:id/models`):
   * - `GEMINI_CLI` на `agy`: живой вывод `agy models`;
   * - `CLAUDE_CLI` (`subscription_login` / `api_key`): актуальный каталог `~/.claude/cache/model-catalog`;
   * - `local_provider`: пусто (локальные модели подставляются из LM Studio / Ollama).
   */
  async listModels(tenantId: string, id: string): Promise<ProviderModelInfo[]> {
    const row = await this.prisma.cliAgent.findFirst({ where: { id, tenantId } });
    if (!row) {
      throw new ElsyncError('CLI_AGENT_NOT_FOUND', 'CLI-агент не найден', { id }, { status: 404 });
    }
    if (row.lastCheckOk === false) return [];

    const cacheKey = `${tenantId}:${row.id}:${row.binPath}:${row.authMode}`;
    const cached = this.modelsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.models;
    }

    const claudeHome = process.env['ELSYNC_CLAUDE_HOME']?.trim() || homedir();
    let models: ProviderModelInfo[] = [];

    if (row.type === 'GEMINI_CLI' && isAgyBinary(row.binPath)) {
      const safeEnv: NodeJS.ProcessEnv = {
        PATH: defaultCliSearchPath(),
        HOME: claudeHome,
      };
      try {
        const res = await this.execVersion(row.binPath, ['models'], {
          env: safeEnv,
          timeout: VERSION_CHECK_TIMEOUT_MS,
        });
        models = parseAgyModelsOutput(res.stdout ?? '');
      } catch {
        models = [];
      }
    } else if (row.type === 'CLAUDE_CLI' && row.authMode !== 'local_provider') {
      models = await readClaudeModelCatalog(claudeHome);
    }

    if (models.length > 0) {
      this.modelsCache.set(cacheKey, {
        expiresAt: Date.now() + CLI_MODELS_CACHE_TTL_MS,
        models,
      });
    }
    return models;
  }

  private invalidateModelsCache(agentId: string): void {
    for (const key of this.modelsCache.keys()) {
      if (key.includes(`:${agentId}:`)) this.modelsCache.delete(key);
    }
  }

  async patch(
    tenantId: string,
    id: string,
    body: PatchCliAgentRequest,
    actor: AuditActor,
  ): Promise<CliAgentView> {
    const existing = await this.prisma.cliAgent.findFirst({ where: { id, tenantId } });
    if (!existing) {
      throw new ElsyncError('CLI_AGENT_NOT_FOUND', 'CLI-агент не найден', { id }, { status: 404 });
    }

    if (body.secretId !== undefined && body.secretId !== null) {
      const secret = await this.prisma.secret.findFirst({
        where: { id: body.secretId, tenantId },
        select: { id: true },
      });
      if (!secret) {
        throw new ElsyncError(
          'SECRET_NOT_FOUND',
          'Секрет для CLI-агента не найден',
          { secretId: body.secretId },
          { status: 404 },
        );
      }
    }

    const nextAuthMode: CliAuthMode = body.authMode ?? toCliAuthMode(existing.authMode);
    const nextLocalProviderId =
      body.localProviderId !== undefined ? body.localProviderId : existing.localProviderId;
    const nextLocalModelId =
      body.localModelId !== undefined ? body.localModelId : existing.localModelId;
    if (nextAuthMode === 'local_provider') {
      await this.assertLocalTarget(tenantId, existing.type, nextLocalProviderId, nextLocalModelId);
    }

    const binPathChanged = body.binPath !== undefined && body.binPath !== existing.binPath;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (body.isDefault === true) {
        await tx.cliAgent.updateMany({
          where: { tenantId, id: { not: id } },
          data: { isDefault: false },
        });
      }

      const row = await tx.cliAgent.update({
        where: { id },
        data: {
          ...(body.isDefault !== undefined && { isDefault: body.isDefault }),
          ...(body.binPath !== undefined && { binPath: body.binPath }),
          ...(body.authMode !== undefined && { authMode: nextAuthMode }),
          ...(body.secretId !== undefined && { secretId: body.secretId }),
          ...(body.localProviderId !== undefined && { localProviderId: body.localProviderId }),
          ...(body.localModelId !== undefined && { localModelId: body.localModelId }),
          ...(body.chatAccess !== undefined && {
            chatAccess: body.chatAccess as unknown as Prisma.InputJsonValue,
          }),
          ...(binPathChanged && {
            version: null,
            lastCheckAt: null,
            lastCheckOk: null,
            lastCheckOutput: null,
          }),
        },
        include: CLI_AGENT_INCLUDE,
      });

      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'cli_agent.update',
          target: `cli_agent:${id}`,
          details: {
            fields: Object.keys(body).filter(
              (k) => body[k as keyof PatchCliAgentRequest] !== undefined,
            ),
          },
        },
        tx,
      );

      return row;
    });

    this.invalidateModelsCache(id);
    return toCliAgentView(updated);
  }

  /** `local_provider`: только Claude CLI и только включённый LM Studio / Ollama этого тенанта. */
  private async assertLocalTarget(
    tenantId: string,
    agentType: CliAgentType,
    providerId: string | null,
    modelId: string | null,
  ): Promise<void> {
    if (agentType !== 'CLAUDE_CLI') {
      throw new ElsyncError(
        'CLI_LOCAL_PROVIDER_UNSUPPORTED',
        'Локальная модель поддерживается только для Claude CLI',
        { agentType },
        { status: 400 },
      );
    }
    if (!providerId || !modelId) {
      throw new ElsyncError(
        'CLI_LOCAL_MODEL_REQUIRED',
        'Для режима «Локальная модель» выберите провайдер и модель',
        {},
        { status: 400 },
      );
    }
    const provider = await this.prisma.aiProvider.findFirst({
      where: { id: providerId, tenantId },
      select: { type: true },
    });
    const allowed: readonly string[] = CLI_LOCAL_PROVIDER_TYPES;
    if (!provider || !allowed.includes(provider.type)) {
      throw new ElsyncError(
        'CLI_LOCAL_PROVIDER_NOT_FOUND',
        'Локальный провайдер (LM Studio / Ollama) не найден',
        { providerId },
        { status: 404 },
      );
    }
  }

  /**
   * Разрешён ли режим `/work` модели CLI-цели чата (Настройки → CLI-агенты → права в чате).
   * Агент ещё не заведён — права по умолчанию.
   */
  async isChatWorkAllowed(
    tenantId: string,
    agentKind: 'claude_cli' | 'gemini_cli',
    modelId: string | null | undefined,
  ): Promise<boolean> {
    const type: CliAgentType = agentKind === 'gemini_cli' ? 'GEMINI_CLI' : 'CLAUDE_CLI';
    const row = await this.prisma.cliAgent.findFirst({
      where: { tenantId, type },
      orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
      select: { chatAccess: true },
    });
    return isChatWorkAllowed(row ? toCliChatAccess(row.chatAccess) : null, modelId);
  }

  async resolveForJob(tenantId: string, agentKind: 'claude_cli' | 'gemini_cli'): Promise<CliAgent> {
    const type: CliAgentType = agentKind === 'gemini_cli' ? 'GEMINI_CLI' : 'CLAUDE_CLI';
    await this.ensureTypeDiscovered(tenantId, type);

    const existing = await this.prisma.cliAgent.findFirst({
      where: { tenantId, type },
      orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    });
    if (existing) return existing;

    // Не найден на PATH сервера: запись с голым именем — дочерний процесс ищет его по своему PATH.
    const hasDefault =
      (await this.prisma.cliAgent.count({ where: { tenantId, isDefault: true } })) > 0;
    return this.prisma.cliAgent.create({
      data: {
        tenantId,
        type,
        binPath: agentKind === 'gemini_cli' ? 'gemini' : 'claude',
        isDefault: type === 'CLAUDE_CLI' && !hasDefault,
        authMode: 'subscription_login',
      },
    });
  }
}
