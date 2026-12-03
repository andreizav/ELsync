import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AGENT_LOG_TAIL_MAX_BYTES, clampAgentLogTtlDays } from '@elsync/shared';
import { isMainRole } from '../app/process-role.js';
import { describeError } from '../common/timeout.js';
import { isPreviewMode } from '../preview/preview-build.js';
import { SecretScrubber } from '../security/secret-scrubber.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ROTATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const LOG_NAME_RE = /^[0-9a-f-]{36}\.log$/;

export interface AgentLogTail {
  available: boolean;
  text: string;
  truncated: boolean;
  sizeBytes: number;
}

/**
 * V3-19: дисковые логи задач worktree (spec §3.7, §12). Тяжёлый вывод CLI-оркестратора — не в БД и
 * не в Redis, а в `ELSYNC_LOGS_DIR/agent-jobs/<jobId>.log`; в БД — только `file://`-ссылка.
 * Каждая строка проходит `SecretScrubber`. Ротация — удаление файлов старше
 * `ELSYNC_LOG_TTL_DAYS` (7–14 дней) при старте main и каждые 6 ч.
 */
@Injectable()
export class AgentLogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentLogService.name);
  private readonly streams = new Map<string, WriteStream>();
  private timer: ReturnType<typeof setInterval> | null = null;

  get logsDir(): string {
    const raw = process.env['ELSYNC_LOGS_DIR']?.trim();
    return path.resolve(raw || path.join(tmpdir(), 'elsync-logs'), 'agent-jobs');
  }

  get ttlDays(): number {
    return clampAgentLogTtlDays(process.env['ELSYNC_LOG_TTL_DAYS']);
  }

  onModuleInit(): void {
    if (isPreviewMode() || !isMainRole()) return;
    void this.rotate().catch((error: unknown) => {
      this.logger.warn(`Ротация логов агентов не выполнена: ${describeError(error)}`);
    });
    this.timer = setInterval(() => {
      void this.rotate().catch(() => {});
    }, ROTATE_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([...this.streams.keys()].map((jobId) => this.close(jobId)));
  }

  /** `file://` лога задачи (файл может ещё не существовать). */
  uriFor(jobId: string): string {
    return pathToFileURL(this.pathFor(jobId)).href;
  }

  /** Дописывает строку (секреты вычищены). Ошибки диска не роняют задачу — только WARN. */
  async append(jobId: string, line: string): Promise<void> {
    let stream = this.streams.get(jobId);
    if (!stream) {
      await mkdir(this.logsDir, { recursive: true });
      stream = createWriteStream(this.pathFor(jobId), { flags: 'a', mode: 0o600 });
      stream.on('error', (error) => {
        this.logger.warn(`Лог задачи ${jobId}: ${describeError(error)}`);
      });
      this.streams.set(jobId, stream);
    }
    const clean = SecretScrubber.scrubString(line.replace(/\r?\n$/, ''));
    stream.write(`${new Date().toISOString()} ${clean}\n`);
  }

  async close(jobId: string): Promise<void> {
    const stream = this.streams.get(jobId);
    if (!stream) return;
    this.streams.delete(jobId);
    await new Promise<void>((resolve) => stream.end(resolve));
  }

  /** Хвост лога по `file://`-ссылке; путь вне каталога логов не читается. */
  async tail(uri: string | null, maxBytes = AGENT_LOG_TAIL_MAX_BYTES): Promise<AgentLogTail> {
    const empty: AgentLogTail = { available: false, text: '', truncated: false, sizeBytes: 0 };
    if (!uri) return empty;
    let filePath: string;
    try {
      filePath = path.resolve(fileURLToPath(uri));
    } catch {
      return empty;
    }
    if (path.dirname(filePath) !== this.logsDir || !LOG_NAME_RE.test(path.basename(filePath))) {
      return empty;
    }
    const handle = await open(filePath, 'r').catch(() => null);
    if (!handle) return empty;
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, Math.max(1, maxBytes));
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      let text = buffer.toString('utf8');
      const truncated = size > length;
      if (truncated) {
        // Начать с целой строки.
        const nl = text.indexOf('\n');
        if (nl >= 0) text = text.slice(nl + 1);
      }
      return { available: true, text, truncated, sizeBytes: size };
    } finally {
      await handle.close();
    }
  }

  /** Удаляет логи старше TTL; открытые на запись не трогает. Возвращает число удалённых файлов. */
  async rotate(now = Date.now()): Promise<number> {
    const dir = this.logsDir;
    const names = await readdir(dir).catch(() => [] as string[]);
    const cutoff = now - this.ttlDays * DAY_MS;
    let removed = 0;
    for (const name of names) {
      if (!LOG_NAME_RE.test(name)) continue;
      if (this.streams.has(name.slice(0, -'.log'.length))) continue;
      const filePath = path.join(dir, name);
      const info = await stat(filePath).catch(() => null);
      if (!info || info.mtimeMs >= cutoff) continue;
      await rm(filePath, { force: true });
      removed += 1;
    }
    if (removed > 0)
      this.logger.log(`Ротация логов агентов: удалено ${removed} (TTL ${this.ttlDays} дн.)`);
    return removed;
  }

  private pathFor(jobId: string): string {
    return path.join(this.logsDir, `${jobId}.log`);
  }
}
