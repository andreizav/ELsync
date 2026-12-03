import { createHash } from 'node:crypto';
import { parentPort } from 'node:worker_threads';
import {
  getQuickJS,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';

/**
 * Worker-поток пула QuickJS/WASM (§6, V3-16):
 * - изолирован от `@elsync/shared` в рантайме (чистый ESM + Node TS type stripping);
 * - на каждый вызов создаёт свежие Runtime + Context с жёстким лимитом памяти и deadline;
 * - внутри доступны только `console`, `crypto.sha256`, `date.format` (без fs/process/env/net).
 */

interface WorkerRequest {
  id: string;
  code: string;
  itemsJson: string;
  timeoutMs: number;
  memoryMb: number;
}

type WorkerErrorCode =
  | 'SANDBOX_TIMEOUT'
  | 'SANDBOX_OOM'
  | 'SANDBOX_RUNTIME_ERROR'
  | 'SANDBOX_INVALID_OUTPUT'
  | 'SANDBOX_PAYLOAD_TOO_LARGE';

interface WorkerResponse {
  id: string;
  ok: boolean;
  items?: Array<{ json: Record<string, unknown> }>;
  ports?: Array<Array<{ json: Record<string, unknown> }>>;
  error?: { code: WorkerErrorCode; message: string; line?: number };
  logs: string[];
  durationMs: number;
}

const MAX_LOG_LINES = 200;
const MAX_LOG_LINE_CHARS = 1000;
const MAX_ITEM_JSON_BYTES = 256 * 1024;
const MAX_BATCH_BYTES = 5 * 1024 * 1024;

let cachedModule: Promise<QuickJSWASMModule> | null = null;

function loadQuickJs(): Promise<QuickJSWASMModule> {
  if (!cachedModule) {
    cachedModule = getQuickJS();
  }
  return cachedModule;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatUtcDate(rawInput: unknown, pattern?: unknown): string {
  const d =
    rawInput instanceof Date
      ? rawInput
      : typeof rawInput === 'number' || typeof rawInput === 'string'
        ? new Date(rawInput)
        : new Date();
  if (Number.isNaN(d.getTime())) {
    return 'Invalid Date';
  }
  if (typeof pattern !== 'string' || pattern.length === 0) {
    return d.toISOString();
  }
  const pad = (n: number): string => String(n).padStart(2, '0');
  return pattern
    .replaceAll('YYYY', String(d.getUTCFullYear()))
    .replaceAll('MM', pad(d.getUTCMonth() + 1))
    .replaceAll('DD', pad(d.getUTCDate()))
    .replaceAll('HH', pad(d.getUTCHours()))
    .replaceAll('mm', pad(d.getUTCMinutes()))
    .replaceAll('ss', pad(d.getUTCSeconds()));
}

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null)
    return String(value);
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractLine(stackOrMessage: string): number | undefined {
  const match =
    /user-code\.js:(\d+)/.exec(stackOrMessage) ?? /:(\d+)(?::\d+)?/.exec(stackOrMessage);
  if (!match?.[1]) return undefined;
  const line = Number(match[1]);
  return Number.isInteger(line) && line > 0 ? line : undefined;
}

function classifyVmError(
  rawError: unknown,
  timedOut: boolean,
): { code: WorkerErrorCode; message: string; line?: number } {
  const errObj = isPlainObject(rawError) ? rawError : {};
  const name = typeof errObj['name'] === 'string' ? errObj['name'] : '';
  const msg =
    typeof errObj['message'] === 'string'
      ? errObj['message']
      : typeof rawError === 'string'
        ? rawError
        : 'Sandbox execution failed';
  const stack = typeof errObj['stack'] === 'string' ? errObj['stack'] : '';
  const combined = `${name} ${msg} ${stack}`;

  if (timedOut || /\binterrupted\b/i.test(combined)) {
    return { code: 'SANDBOX_TIMEOUT', message: 'Превышен таймаут выполнения в песочнице QuickJS' };
  }
  if (/out of memory|memory limit/i.test(combined)) {
    return { code: 'SANDBOX_OOM', message: 'Превышен лимит памяти песочницы QuickJS' };
  }
  const line = extractLine(`${stack}\n${msg}`);
  return {
    code: 'SANDBOX_RUNTIME_ERROR',
    message: msg.slice(0, 1000) || 'Runtime error',
    ...(line !== undefined && { line }),
  };
}

function normalizeItemsArray(
  raw: unknown,
):
  | { items: Array<{ json: Record<string, unknown> }>; totalBytes: number }
  | { error: string; tooLarge?: boolean } {
  if (!Array.isArray(raw)) {
    return { error: 'Код должен вернуть массив объектов { json } или массив портов [[{ json }]]' };
  }
  const items: Array<{ json: Record<string, unknown> }> = [];
  let totalBytes = 2;
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!isPlainObject(entry) || !isPlainObject(entry['json'])) {
      return { error: `Элемент #${i} должен иметь вид { json: { ... } }` };
    }
    let jsonClone: Record<string, unknown>;
    let serialized: string;
    try {
      serialized = JSON.stringify(entry['json']);
      jsonClone = JSON.parse(serialized) as Record<string, unknown>;
    } catch {
      return { error: `Элемент #${i} содержит несериализуемое значение в json` };
    }
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > MAX_ITEM_JSON_BYTES) {
      return {
        error: `Элемент #${i}: json (${bytes} Б) превышает лимит ${MAX_ITEM_JSON_BYTES} Б`,
        tooLarge: true,
      };
    }
    totalBytes += bytes;
    if (totalBytes > MAX_BATCH_BYTES) {
      return {
        error: `Суммарный размер батча превышает лимит ${MAX_BATCH_BYTES} Б`,
        tooLarge: true,
      };
    }
    items.push({ json: jsonClone });
  }
  return { items, totalBytes };
}

function normalizeOutput(
  raw: unknown,
):
  | { kind: 'items'; items: Array<{ json: Record<string, unknown> }> }
  | { kind: 'ports'; ports: Array<Array<{ json: Record<string, unknown> }>> }
  | { kind: 'error'; code: WorkerErrorCode; message: string } {
  if (!Array.isArray(raw)) {
    return {
      kind: 'error',
      code: 'SANDBOX_INVALID_OUTPUT',
      message: 'Код должен вернуть массив { json }[] или массив веток { json }[][]',
    };
  }
  // Пустой массив допустим (0 элементов на выходе).
  if (raw.length === 0) {
    return { kind: 'items', items: [] };
  }
  // Многопортовый вывод: [[...], [...]]
  if (Array.isArray(raw[0])) {
    const ports: Array<Array<{ json: Record<string, unknown> }>> = [];
    for (let p = 0; p < raw.length; p++) {
      const checked = normalizeItemsArray(raw[p]);
      if ('error' in checked) {
        return {
          kind: 'error',
          code: checked.tooLarge ? 'SANDBOX_PAYLOAD_TOO_LARGE' : 'SANDBOX_INVALID_OUTPUT',
          message: `Порт #${p}: ${checked.error}`,
        };
      }
      ports.push(checked.items);
    }
    return { kind: 'ports', ports };
  }
  const checked = normalizeItemsArray(raw);
  if ('error' in checked) {
    return {
      kind: 'error',
      code: checked.tooLarge ? 'SANDBOX_PAYLOAD_TOO_LARGE' : 'SANDBOX_INVALID_OUTPUT',
      message: checked.error,
    };
  }
  return { kind: 'items', items: checked.items };
}

function injectHelpers(
  vm: QuickJSContext,
  track: <T extends QuickJSHandle>(h: T) => T,
  logs: string[],
): void {
  const pushLog = (prefix: string, args: QuickJSHandle[]): void => {
    if (logs.length >= MAX_LOG_LINES) return;
    const text = args.map((arg) => formatLogArg(vm.dump(arg))).join(' ');
    const line = prefix ? `${prefix} ${text}` : text;
    logs.push(line.slice(0, MAX_LOG_LINE_CHARS));
  };

  const consoleObj = track(vm.newObject());
  for (const [method, prefix] of [
    ['log', ''],
    ['info', ''],
    ['warn', '[warn]'],
    ['error', '[error]'],
  ] as const) {
    const fn = track(
      vm.newFunction(method, (...args) => {
        pushLog(prefix, args);
      }),
    );
    vm.setProp(consoleObj, method, fn);
  }
  vm.setProp(vm.global, 'console', consoleObj);

  const cryptoObj = track(vm.newObject());
  const sha256Fn = track(
    vm.newFunction('sha256', (inputHandle) => {
      const raw = inputHandle ? vm.dump(inputHandle) : '';
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
      const hex = createHash('sha256').update(text, 'utf8').digest('hex');
      return vm.newString(hex);
    }),
  );
  vm.setProp(cryptoObj, 'sha256', sha256Fn);
  vm.setProp(vm.global, 'crypto', cryptoObj);

  const dateObj = track(vm.newObject());
  const dateFormatFn = track(
    vm.newFunction('format', (inputHandle, patternHandle) => {
      const inputVal = inputHandle ? vm.dump(inputHandle) : undefined;
      const patternVal = patternHandle ? vm.dump(patternHandle) : undefined;
      return vm.newString(formatUtcDate(inputVal, patternVal));
    }),
  );
  vm.setProp(dateObj, 'format', dateFormatFn);
  vm.setProp(vm.global, 'date', dateObj);
}

async function runInQuickJs(req: WorkerRequest): Promise<WorkerResponse> {
  const startedAt = Date.now();
  const logs: string[] = [];
  const timeoutMs = clampInt(req.timeoutMs, 50, 30_000, 15_000);
  const memoryMb = clampInt(req.memoryMb, 8, 128, 64);
  const inputBytes = Buffer.byteLength(req.itemsJson, 'utf8');
  if (inputBytes > MAX_BATCH_BYTES) {
    return {
      id: req.id,
      ok: false,
      error: {
        code: 'SANDBOX_PAYLOAD_TOO_LARGE',
        message: `Размер входного батча (${inputBytes} Б) превышает лимит ${MAX_BATCH_BYTES} Б`,
      },
      logs,
      durationMs: Date.now() - startedAt,
    };
  }

  let QuickJS: QuickJSWASMModule;
  try {
    QuickJS = await loadQuickJs();
  } catch (error) {
    return {
      id: req.id,
      ok: false,
      error: {
        code: 'SANDBOX_RUNTIME_ERROR',
        message: `Ошибка инициализации QuickJS WASM: ${error instanceof Error ? error.message : String(error)}`,
      },
      logs,
      durationMs: Date.now() - startedAt,
    };
  }

  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(memoryMb * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  runtime.setInterruptHandler(() => {
    if (Date.now() > deadline) {
      timedOut = true;
      return true;
    }
    return false;
  });

  const vm = runtime.newContext();
  const handles: QuickJSHandle[] = [];
  const track = <T extends QuickJSHandle>(handle: T): T => {
    handles.push(handle);
    return handle;
  };

  try {
    injectHelpers(vm, track, logs);

    const jsonLiteral = track(vm.newString(req.itemsJson));
    vm.setProp(vm.global, '__ELSYNC_ITEMS_RAW__', jsonLiteral);
    const parsedItemsRes = vm.evalCode(
      '(() => { const v = JSON.parse(__ELSYNC_ITEMS_RAW__); delete globalThis.__ELSYNC_ITEMS_RAW__; return v; })()',
      'elsync-input.js',
    );
    if (parsedItemsRes.error) {
      const errHandle = track(parsedItemsRes.error);
      return {
        id: req.id,
        ok: false,
        error: classifyVmError(vm.dump(errHandle), timedOut),
        logs,
        durationMs: Date.now() - startedAt,
      };
    }
    const itemsHandle = track(parsedItemsRes.value);

    // 1. Пробуем как выражение-функцию `(items) => ...` или body statements.
    let compiledFn: QuickJSHandle | null = null;
    const exprRes = vm.evalCode(`(${req.code}\n)`, 'user-code.js');
    if (exprRes.error) {
      track(exprRes.error);
    } else {
      const exprHandle = track(exprRes.value);
      if (vm.typeof(exprHandle) === 'function') {
        compiledFn = exprHandle;
      }
    }

    if (!compiledFn) {
      const stmtRes = vm.evalCode(`(async function(items) {${req.code}\n})`, 'user-code.js');
      if (stmtRes.error) {
        const errHandle = track(stmtRes.error);
        return {
          id: req.id,
          ok: false,
          error: classifyVmError(vm.dump(errHandle), timedOut),
          logs,
          durationMs: Date.now() - startedAt,
        };
      }
      compiledFn = track(stmtRes.value);
    }

    const callRes = vm.callFunction(compiledFn, vm.undefined, itemsHandle);
    if (callRes.error) {
      const errHandle = track(callRes.error);
      return {
        id: req.id,
        ok: false,
        error: classifyVmError(vm.dump(errHandle), timedOut),
        logs,
        durationMs: Date.now() - startedAt,
      };
    }
    let resultHandle = track(callRes.value);

    while (runtime.hasPendingJob()) {
      const pendingRes = runtime.executePendingJobs(100);
      if (pendingRes.error) {
        const errHandle = track(pendingRes.error);
        return {
          id: req.id,
          ok: false,
          error: classifyVmError(vm.dump(errHandle), timedOut),
          logs,
          durationMs: Date.now() - startedAt,
        };
      }
      if (Date.now() > deadline) {
        timedOut = true;
        return {
          id: req.id,
          ok: false,
          error: classifyVmError('interrupted', true),
          logs,
          durationMs: Date.now() - startedAt,
        };
      }
    }

    const promiseState = vm.getPromiseState(resultHandle);
    if (promiseState.type === 'rejected') {
      const errHandle = track(promiseState.error);
      return {
        id: req.id,
        ok: false,
        error: classifyVmError(vm.dump(errHandle), timedOut),
        logs,
        durationMs: Date.now() - startedAt,
      };
    }
    if (promiseState.type === 'pending') {
      return {
        id: req.id,
        ok: false,
        error: {
          code: 'SANDBOX_RUNTIME_ERROR',
          message:
            'Асинхронный Promise в песочнице остался в состоянии pending (нет внешних таймеров/сети)',
        },
        logs,
        durationMs: Date.now() - startedAt,
      };
    }
    if (promiseState.type === 'fulfilled') {
      resultHandle = track(promiseState.value);
    }

    const rawOutput = vm.dump(resultHandle) as unknown;
    const normalized = normalizeOutput(rawOutput);
    if (normalized.kind === 'error') {
      return {
        id: req.id,
        ok: false,
        error: { code: normalized.code, message: normalized.message },
        logs,
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      id: req.id,
      ok: true,
      ...(normalized.kind === 'items' && { items: normalized.items }),
      ...(normalized.kind === 'ports' && { ports: normalized.ports }),
      logs,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      id: req.id,
      ok: false,
      error: classifyVmError(
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : error,
        timedOut,
      ),
      logs,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    for (let i = handles.length - 1; i >= 0; i--) {
      const h = handles[i];
      if (h && h.alive) {
        h.dispose();
      }
    }
    try {
      vm.dispose();
    } finally {
      runtime.dispose();
    }
  }
}

parentPort?.on('message', (req: WorkerRequest) => {
  void runInQuickJs(req).then((res) => {
    parentPort?.postMessage(res);
  });
});
