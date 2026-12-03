import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  SANDBOX_DEFAULT_MEMORY_MB,
  SANDBOX_DEFAULT_TIMEOUT_MS,
  SANDBOX_MAX_BATCH_BYTES,
  SANDBOX_MAX_ITEM_JSON_BYTES,
  SANDBOX_MAX_MEMORY_MB,
  SANDBOX_MAX_TIMEOUT_MS,
  type SandboxEvalItem,
  type SandboxEvalRequest,
  type SandboxEvalResponse,
} from '@elsync/shared';

interface PendingTask {
  id: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (res: SandboxEvalResponse) => void;
  startedAt: number;
}

interface PoolSlot {
  worker: Worker;
  busy: boolean;
  current: PendingTask | null;
}

interface QueuedTask {
  id: string;
  code: string;
  itemsJson: string;
  timeoutMs: number;
  memoryMb: number;
  resolve: (res: SandboxEvalResponse) => void;
}

export const SANDBOX_OPTIONS = Symbol('SANDBOX_OPTIONS');

export interface SandboxOptions {
  threads?: number;
  killGraceMs?: number;
}

const DEFAULT_POOL_SIZE = 2;
const MAX_POOL_SIZE = 8;
const DEFAULT_KILL_GRACE_MS = 2_000;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function workerModuleUrl(): URL {
  return new URL(
    import.meta.url.endsWith('.ts') ? './sandbox.worker.ts' : './sandbox.worker.js',
    import.meta.url,
  );
}

/**
 * Пул `worker_threads` с песочницей QuickJS / WASM (§6, V3-16):
 * - синхронный eval не блокирует event loop воркера и продление lock BullMQ;
 * - память ≤ 128 МБ, таймаут ≤ 30 с + страховочный `worker.terminate()`;
 * - вход/выход — только JSON-клон `items[].json` (без `binary`, `fs`, `env`, сети).
 */
@Injectable()
export class QuickJsSandboxService implements OnModuleDestroy {
  private readonly logger = new Logger(QuickJsSandboxService.name);
  private readonly poolSize: number;
  private readonly killGraceMs: number;
  private readonly slots: PoolSlot[] = [];
  private readonly waiting: QueuedTask[] = [];
  private destroyed = false;

  constructor(@Optional() @Inject(SANDBOX_OPTIONS) options: SandboxOptions = {}) {
    const envThreads = Number(process.env['SANDBOX_THREADS'] ?? DEFAULT_POOL_SIZE);
    this.poolSize = clamp(options.threads ?? envThreads, 1, MAX_POOL_SIZE);
    this.killGraceMs = Math.max(100, options.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    while (this.waiting.length > 0) {
      const next = this.waiting.shift();
      next?.resolve({
        ok: false,
        error: { code: 'SANDBOX_RUNTIME_ERROR', message: 'Песочница остановлена' },
        logs: [],
        durationMs: 0,
      });
    }
    const terminations = this.slots.map(async (slot) => {
      if (slot.current) {
        clearTimeout(slot.current.timer);
        slot.current.resolve({
          ok: false,
          error: { code: 'SANDBOX_TIMEOUT', message: 'Песочница остановлена' },
          logs: [],
          durationMs: Date.now() - slot.current.startedAt,
        });
        slot.current = null;
      }
      await slot.worker.terminate().catch(() => 0);
    });
    this.slots.length = 0;
    await Promise.all(terminations);
  }

  async run(request: SandboxEvalRequest): Promise<SandboxEvalResponse> {
    if (this.destroyed) {
      return {
        ok: false,
        error: { code: 'SANDBOX_RUNTIME_ERROR', message: 'Песочница остановлена' },
        logs: [],
        durationMs: 0,
      };
    }

    const timeoutMs = clamp(
      request.timeoutMs ?? SANDBOX_DEFAULT_TIMEOUT_MS,
      50,
      SANDBOX_MAX_TIMEOUT_MS,
    );
    const memoryMb = clamp(request.memoryMb ?? SANDBOX_DEFAULT_MEMORY_MB, 8, SANDBOX_MAX_MEMORY_MB);

    const validationError = this.serializeItems(request.items);
    if (typeof validationError !== 'string') {
      return validationError;
    }

    this.ensurePoolInitialized();

    return new Promise<SandboxEvalResponse>((resolve) => {
      const task: QueuedTask = {
        id: randomUUID(),
        code: request.code,
        itemsJson: validationError,
        timeoutMs,
        memoryMb,
        resolve,
      };
      this.enqueueOrDispatch(task);
    });
  }

  /**
   * Вычисляет шаблон вида `"Привет, {{ $json.name }}"` или чистое выражение `"{{ $json.count * 2 }}"`
   * строго внутри QuickJS (spec §6).
   */
  async evaluateExpression(
    template: string,
    itemJson: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    if (!template.includes('{{')) return template;
    const pureMatch = /^\{\{\s*([\s\S]+?)\s*\}\}$/.exec(template.trim());
    if (pureMatch?.[1]) {
      const expr = pureMatch[1];
      const res = await this.run({
        code: `const $json = (items[0] && items[0].json) || {}; const __v = (${expr}); return [{ json: { __value: __v === undefined ? null : __v } }];`,
        items: [{ json: { ...itemJson } }],
        timeoutMs: 1_000,
        memoryMb: 16,
      });
      if (!res.ok) {
        throw new Error(res.error?.message ?? 'Ошибка вычисления выражения QuickJS');
      }
      return res.items?.[0]?.json['__value'];
    }

    // Строковая интерполяция `prefix {{ expr }} suffix`
    const matches = [...template.matchAll(/\{\{\s*([\s\S]+?)\s*\}\}/g)];
    let result = template;
    for (const m of matches) {
      const expr = m[1];
      if (!expr) continue;
      const res = await this.run({
        code: `const $json = (items[0] && items[0].json) || {}; const __v = (${expr}); return [{ json: { __value: __v === undefined || __v === null ? '' : String(__v) } }];`,
        items: [{ json: { ...itemJson } }],
        timeoutMs: 1_000,
        memoryMb: 16,
      });
      if (!res.ok) {
        throw new Error(res.error?.message ?? 'Ошибка вычисления выражения QuickJS');
      }
      result = result.replace(m[0], String(res.items?.[0]?.json['__value'] ?? ''));
    }
    return result;
  }

  private serializeItems(items: readonly SandboxEvalItem[]): string | SandboxEvalResponse {
    const clean: SandboxEvalItem[] = [];
    let totalBytes = 2;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      let cloned: Record<string, unknown>;
      let serialized: string;
      try {
        serialized = JSON.stringify(item.json);
        cloned = JSON.parse(serialized) as Record<string, unknown>;
      } catch {
        return {
          ok: false,
          error: {
            code: 'SANDBOX_INVALID_OUTPUT',
            message: `Входной item #${i} не является сериализуемым JSON`,
          },
          logs: [],
          durationMs: 0,
        };
      }
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > SANDBOX_MAX_ITEM_JSON_BYTES) {
        return {
          ok: false,
          error: {
            code: 'SANDBOX_PAYLOAD_TOO_LARGE',
            message: `Входной item #${i}: json (${bytes} Б) > ${SANDBOX_MAX_ITEM_JSON_BYTES} Б`,
          },
          logs: [],
          durationMs: 0,
        };
      }
      totalBytes += bytes;
      if (totalBytes > SANDBOX_MAX_BATCH_BYTES) {
        return {
          ok: false,
          error: {
            code: 'SANDBOX_PAYLOAD_TOO_LARGE',
            message: `Размер батча > ${SANDBOX_MAX_BATCH_BYTES} Б`,
          },
          logs: [],
          durationMs: 0,
        };
      }
      clean.push({ json: cloned });
    }
    return JSON.stringify(clean);
  }

  private ensurePoolInitialized(): void {
    while (this.slots.length < this.poolSize) {
      this.slots.push(this.createSlot());
    }
  }

  private createSlot(): PoolSlot {
    const worker = new Worker(workerModuleUrl());
    const slot: PoolSlot = { worker, busy: false, current: null };

    worker.on('message', (msg: SandboxEvalResponse & { id: string }) => {
      const active = slot.current;
      if (!active || active.id !== msg.id) return;
      clearTimeout(active.timer);
      slot.current = null;
      slot.busy = false;
      active.resolve({
        ok: msg.ok,
        ...(msg.items !== undefined && { items: msg.items }),
        ...(msg.ports !== undefined && { ports: msg.ports }),
        ...(msg.error !== undefined && { error: msg.error }),
        logs: msg.logs,
        durationMs: msg.durationMs,
      });
      this.drainQueue();
    });

    worker.on('error', (error) => {
      this.logger.warn(`Sandbox worker error: ${error.message}`);
      this.recoverSlot(slot, `Сбой worker-потока песочницы: ${error.message}`);
    });

    worker.on('exit', (code) => {
      if (this.destroyed || !slot.current) return;
      this.recoverSlot(slot, `Worker-поток песочницы завершился с кодом ${code}`);
    });

    return slot;
  }

  private recoverSlot(slot: PoolSlot, message: string): void {
    const active = slot.current;
    if (active) {
      clearTimeout(active.timer);
      slot.current = null;
      active.resolve({
        ok: false,
        error: { code: 'SANDBOX_RUNTIME_ERROR', message },
        logs: [],
        durationMs: Date.now() - active.startedAt,
      });
    }
    const idx = this.slots.indexOf(slot);
    if (idx >= 0 && !this.destroyed) {
      this.slots[idx] = this.createSlot();
      this.drainQueue();
    }
  }

  private enqueueOrDispatch(task: QueuedTask): void {
    const free = this.slots.find((s) => !s.busy);
    if (!free) {
      this.waiting.push(task);
      return;
    }
    this.dispatchToSlot(free, task);
  }

  private drainQueue(): void {
    while (this.waiting.length > 0) {
      const free = this.slots.find((s) => !s.busy);
      if (!free) return;
      const next = this.waiting.shift();
      if (next) this.dispatchToSlot(free, next);
    }
  }

  private dispatchToSlot(slot: PoolSlot, task: QueuedTask): void {
    slot.busy = true;
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      if (slot.current?.id !== task.id) return;
      slot.current = null;
      slot.busy = true;
      this.logger.warn(`QuickJS worker terminate after ${task.timeoutMs + this.killGraceMs}ms`);
      void slot.worker.terminate().finally(() => {
        const idx = this.slots.indexOf(slot);
        if (idx >= 0 && !this.destroyed) {
          this.slots[idx] = this.createSlot();
          this.drainQueue();
        }
      });
      task.resolve({
        ok: false,
        error: {
          code: 'SANDBOX_TIMEOUT',
          message: `Таймаут песочницы QuickJS (${task.timeoutMs} мс, принудительное завершение потока)`,
        },
        logs: [],
        durationMs: Date.now() - startedAt,
      });
    }, task.timeoutMs + this.killGraceMs);
    timer.unref();

    slot.current = {
      id: task.id,
      timer,
      resolve: task.resolve,
      startedAt,
    };
    slot.worker.postMessage({
      id: task.id,
      code: task.code,
      itemsJson: task.itemsJson,
      timeoutMs: task.timeoutMs,
      memoryMb: task.memoryMb,
    });
  }
}
