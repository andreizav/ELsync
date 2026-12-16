import {
  HttpErrorResponse,
  HttpHeaders,
  HttpResponse,
  type HttpEvent,
  type HttpRequest,
} from '@angular/common/http';
import { Injectable, signal } from '@angular/core';
import type {
  AgentInstructionLogResponse,
  AgentInstructionView,
  AiProvider,
  Alert,
  ChatAttachment,
  ChatMessage,
  ChatScopeTypeV3,
  ChatThread,
  ChatWorkSession,
  CliAgentView,
  ErrorResponse,
  PublicationView,
  LocalProviderDiscovery,
  ProviderModelInfo,
  ProviderType,
  RealtimeEventType,
  RealtimeEvents,
  RunView,
  TokenBudgetStatus,
  UserInputRequest,
  WorkflowRunProgress,
} from '@elsync/shared';
import { webhookUrl, workflowRunFromRunView } from '@elsync/shared';
import { API_PREFIX } from '@elsync/shared/constants';
import { NEVER, Observable, mergeMap, of, throwError, timer } from 'rxjs';
import type { RealtimeSocketLike } from '../../core/realtime.service';
import {
  CATALOG,
  NODE_CATALOG,
  ROUTINE_DETAIL,
  WORKFLOW_DETAIL,
  WORKFLOW_ID,
} from '../../testing/fixtures';
import { MockWorkflowStore } from './mock-workflow-store';
import {
  MOCK_AGENT_INSTRUCTIONS,
  MOCK_ALERTS,
  MOCK_CHAT_MESSAGES,
  MOCK_INSTRUCTION_GATES,
  MOCK_INSTRUCTION_LOG,
  MOCK_INSTRUCTION_PUBLISHED_ID,
  MOCK_STREAM_MESSAGES,
  MOCK_STREAM_PARTIAL,
  MOCK_STREAM_REPLY_ID,
  MOCK_STREAM_THREAD_ID,
  MOCK_CHAT_THREADS,
  MOCK_CLI_AGENTS,
  MOCK_DEVICES,
  MOCK_PUBLICATIONS,
  MOCK_EXPERIENCE,
  MOCK_GOOGLE_ACCOUNTS,
  MOCK_HEALTH,
  MOCK_ME,
  MOCK_LOCAL_DISCOVERY,
  MOCK_MODEL_PRICES,
  MOCK_TOKEN_BUDGETS,
  MOCK_MODEL_PROFILES,
  MOCK_PROVIDER_MODELS,
  MOCK_PROVIDERS,
  MOCK_RUN_STEPS,
  MOCK_RUNS,
  MOCK_SETTING_DEFINITIONS,
  MOCK_SETTING_VALUES,
  MOCK_SNAPSHOT,
  MOCK_USAGE,
  MOCK_USER_INPUT,
} from '../../testing/mock-fixtures';

/** Сценарий ответов mock-API (переключатель состояний `/lab`). */
export type MockScenario = 'populated' | 'empty' | 'loading' | 'error';

/** Заголовок каждого ответа mock-API; по нему проверка prod-бандла ловит утечку моков. */
export const MOCK_API_HEADER = 'x-elsync-mock';

export interface MockConfig {
  /** Искусственная задержка ответа (мс); `ui:snap` ставит 0. */
  latencyMs: number;
  /** Пошаговая симуляция `run.progress` после старта запуска. */
  simulateRuns: boolean;
}

declare global {
  interface Window {
    /** Переопределение конфигурации стенда (Playwright `addInitScript`). */
    __ELSYNC_MOCK__?: Partial<MockConfig>;
  }
}

const BASE = `/${API_PREFIX}`;
const TENANT = 'owner';

type Json = unknown;
interface MockError {
  status: number;
  body: ErrorResponse;
}
type HandlerResult = Json | MockError;
type Handler = (match: RegExpMatchArray, req: HttpRequest<unknown>) => HandlerResult;
interface Route {
  method: string;
  pattern: RegExp;
  populated: Handler;
  /** Ответ сценария `empty`; по умолчанию — `[]` для GET и обычный ответ для записи. */
  empty?: Handler;
}

function notFound(what: string): MockError {
  return {
    status: 404,
    body: { error: { code: 'NOT_FOUND', message: `mock: ${what} не найден` } },
  };
}

function isMockError(value: HandlerResult): value is MockError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    'body' in value &&
    typeof (value as { status: unknown }).status === 'number'
  );
}

/** Детерминированный uuid для созданных в стенде сущностей. */
function mockId(n: number): string {
  const hex = n.toString(16).padStart(12, '0');
  return `01937a5e-ffff-7000-8000-${hex}`;
}

/** Сокет Socket.IO без сети: события «сервера» шлёт `MockBackend`. */
export class MockRealtimeSocket implements RealtimeSocketLike {
  connected = true;
  private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>();

  on(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  /** subscribe/unsubscribe комнат стенд игнорирует: события получают все. */
  emit(): this {
    return this;
  }

  disconnect(): this {
    this.connected = false;
    return this;
  }

  fire(event: string, payload?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }
}

/**
 * In-memory бэкенд стенда UI-First (`pnpm dev:ui`, V3-01): REST `/api/v1/**` по фикстурам
 * `testing/mock-fixtures.ts` и симуляция Realtime. Подключается только конфигурацией сборки
 * `mock` (`dev-tools.mock.ts`) и не попадает в production-бандл.
 */
@Injectable()
export class MockBackend {
  readonly scenario = signal<MockScenario>('populated');
  readonly config: MockConfig = {
    latencyMs: 150,
    simulateRuns: true,
    ...(typeof window === 'undefined' ? {} : window.__ELSYNC_MOCK__),
  };

  private socket: MockRealtimeSocket | null = null;
  private seq = 0;
  private readonly runs: RunView[] = [...MOCK_RUNS];
  private readonly alerts: Alert[] = MOCK_ALERTS.map((a) => ({ ...a }));
  private readonly messages: ChatMessage[] = [...MOCK_CHAT_MESSAGES, ...MOCK_STREAM_MESSAGES];
  private readonly threads: ChatThread[] = MOCK_CHAT_THREADS.map((t) => ({ ...t }));
  private readonly inputRequests: UserInputRequest[] = [{ ...MOCK_USER_INPUT }];
  private readonly budgets: TokenBudgetStatus[] = MOCK_TOKEN_BUDGETS.map((b) => ({ ...b }));
  /** V3-11b: провайдеры стенда изменяемы — «Подключить» из баннера реально добавляет провайдера. */
  private readonly providers: AiProvider[] = MOCK_PROVIDERS.map((p) => ({ ...p }));
  private readonly instructions: AgentInstructionView[] = MOCK_AGENT_INSTRUCTIONS.map((i) => ({
    ...i,
    subagentRuns: [...i.subagentRuns],
  }));
  /** Режим `/work`: открытая ветка треда (`feat/chat-*`). */
  private readonly workSessions = new Map<string, ChatWorkSession>();
  private readonly publications: PublicationView[] = MOCK_PUBLICATIONS.map((p) => ({ ...p }));
  private readonly cliAgents: CliAgentView[] = MOCK_CLI_AGENTS.map((a) => ({ ...a }));
  private readonly workflowStore = new MockWorkflowStore(
    () => mockId(++this.seq),
    this.runs,
    this.alerts,
    (type, data) => this.emit(type, data),
  );
  private readonly routes: Route[] = this.buildRoutes();

  // ── Realtime ────────────────────────────────────────────────────

  connectSocket(): MockRealtimeSocket {
    const socket = new MockRealtimeSocket();
    this.socket = socket;
    // Слушатели RealtimeService вешаются после фабрики — статус ядра шлём следующей задачей.
    setTimeout(() => {
      this.emit('core.status', {
        status: 'active',
        processRole: 'main',
        components: MOCK_HEALTH.components,
      });
    }, 0);
    return socket;
  }

  emit<K extends RealtimeEventType>(type: K, data: RealtimeEvents[K]): void {
    this.socket?.fire(type, { type, ts: new Date().toISOString(), tenantId: TENANT, data });
  }

  /** Новый OPEN-алерт (кнопка `/lab`). */
  simulateAlert(): void {
    const base = MOCK_ALERTS[0];
    if (!base) return;
    const alert: Alert = { ...base, id: mockId(++this.seq), status: 'OPEN' };
    this.alerts.unshift(alert);
    this.emit('alert.created', alert);
  }

  /** Запуск сценария с пошаговым `workflow.run.progress` (как воркер, но в RAM браузера). */
  startRun(workflowId: string): RunView {
    const base = this.runs[0] ?? MOCK_RUNS[0];
    if (!base) throw new Error('mock: нет базового запуска');
    const now = new Date().toISOString();
    const run: RunView = {
      ...base,
      id: mockId(++this.seq),
      routineId: workflowId,
      status: 'QUEUED',
      itemsTotal: null,
      itemsDone: 0,
      itemsFailed: 0,
      itemsSkipped: 0,
      queuedAt: now,
      startedAt: null,
      finishedAt: null,
    };
    this.runs.unshift(run);
    const lifecycle = { workflowRunId: run.id, workflowId, target: run.target };
    this.emit('workflow.run.queued', { ...lifecycle, status: 'QUEUED' });
    if (!this.config.simulateRuns) return run;

    const nodeIds = WORKFLOW_DETAIL.draftVersion?.graph.nodes.map((n) => n.id) ?? [];
    const total = 12;
    let done = 0;
    this.emit('workflow.run.started', { ...lifecycle, status: 'RUNNING' });
    const tick = setInterval(() => {
      done += 1;
      const finished = done >= total;
      const progress: WorkflowRunProgress = {
        workflowRunId: run.id,
        status: finished ? 'SUCCEEDED' : 'RUNNING',
        itemsTotal: total,
        itemsDone: done,
        itemsFailed: 0,
        perNode: Object.fromEntries(
          nodeIds.map((id, i) => [
            id,
            { done: Math.max(0, Math.min(total, done + 1 - i)), failed: 0 },
          ]),
        ),
      };
      this.emit('workflow.run.progress', progress);
      if (finished) {
        clearInterval(tick);
        Object.assign(run, {
          status: 'SUCCEEDED',
          itemsTotal: total,
          itemsDone: total,
          finishedAt: new Date().toISOString(),
        });
        this.emit('workflow.run.finished', { ...lifecycle, status: 'SUCCEEDED' });
      }
    }, 400);
    return run;
  }

  // ── REST ────────────────────────────────────────────────────────

  handle(req: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    const url = new URL(req.urlWithParams, 'http://mock');
    const path = url.pathname.slice(BASE.length) || '/';
    const route = this.routes.find((r) => r.method === req.method && r.pattern.test(path));
    const deprecated = /^\/(routines|elements)(\/|$)/.test(path);
    const match = route ? path.match(route.pattern) : null;
    const scenario = path === '/health' ? 'populated' : this.scenario();

    if (scenario === 'loading') return NEVER;
    if (scenario === 'error') {
      return this.respond(
        req,
        {
          status: 500,
          body: { error: { code: 'MOCK_SERVER_ERROR', message: 'mock: сервер ответил ошибкой' } },
        },
        deprecated,
      );
    }

    let result: HandlerResult;
    if (!route || !match) {
      result = req.method === 'GET' ? [] : {};
    } else if (scenario === 'empty') {
      result = route.empty
        ? route.empty(match, req)
        : req.method === 'GET'
          ? []
          : route.populated(match, req);
    } else {
      result = route.populated(match, req);
    }
    return this.respond(req, result, deprecated);
  }

  /** `deprecated` — V2-алиас (`/routines/*`, `/elements/*`): как сервер с V3-06, `Deprecation: true`. */
  private respond(
    req: HttpRequest<unknown>,
    result: HandlerResult,
    deprecated = false,
  ): Observable<HttpEvent<unknown>> {
    const headers = new HttpHeaders({
      [MOCK_API_HEADER]: '1',
      ...(deprecated && { Deprecation: 'true' }),
    });
    const url = req.urlWithParams;
    const delayed = <T>(factory: () => Observable<T>): Observable<T> =>
      this.config.latencyMs > 0 ? timer(this.config.latencyMs).pipe(mergeMap(factory)) : factory();
    if (isMockError(result)) {
      const error = new HttpErrorResponse({
        status: result.status,
        error: result.body,
        headers,
        url,
      });
      return delayed(() => throwError(() => error));
    }
    const status = req.method === 'DELETE' && result === null ? 204 : 200;
    return delayed(() => of(new HttpResponse({ status, body: result, headers, url })));
  }

  private buildRoutes(): Route[] {
    const workflowId = WORKFLOW_ID;
    const json = (req: HttpRequest<unknown>): Record<string, unknown> =>
      typeof req.body === 'object' && req.body !== null
        ? (req.body as Record<string, unknown>)
        : {};

    return [
      { method: 'GET', pattern: /^\/health$/, populated: () => MOCK_HEALTH },
      { method: 'GET', pattern: /^\/me$/, populated: () => MOCK_ME },
      {
        method: 'GET',
        pattern: /^\/folders\/tree$/,
        populated: () => this.workflowStore.getTree(),
      },
      {
        method: 'POST',
        pattern: /^\/folders$/,
        populated: (_m, req) => this.workflowStore.createFolder(json(req)),
      },
      {
        method: 'DELETE',
        pattern: /^\/folders\/([^/]+)$/,
        populated: (m, req) => {
          const url = new URL(req.urlWithParams, 'http://mock');
          const cascade = url.searchParams.get('cascade') === 'true';
          return this.workflowStore.deleteFolder(m[1] ?? '', cascade);
        },
      },
      {
        method: 'POST',
        pattern: /^\/project\/reset$/,
        populated: () => this.workflowStore.resetProject(),
      },
      { method: 'GET', pattern: /^\/elements$/, populated: () => CATALOG },
      // V3 REST поверх фикстур V3.
      {
        method: 'GET',
        pattern: /^\/workflows$/,
        populated: () => this.workflowStore.listWorkflows(),
      },
      {
        method: 'POST',
        pattern: /^\/workflows$/,
        populated: (_m, req) => this.workflowStore.createWorkflow(json(req)),
      },
      {
        method: 'POST',
        pattern: /^\/workflows\/import$/,
        populated: () => ({
          workflow: WORKFLOW_DETAIL.workflow,
          draftVersion: WORKFLOW_DETAIL.draftVersion,
          missingNodes: [],
        }),
      },
      {
        method: 'GET',
        pattern: /^\/workflows\/([^/]+)$/,
        populated: (m) => this.workflowStore.getWorkflow(m[1] ?? ''),
        empty: () => notFound('сценарий'),
      },
      {
        method: 'PATCH',
        pattern: /^\/workflows\/([^/]+)$/,
        populated: (m, req) => this.workflowStore.updateWorkflow(m[1] ?? '', json(req)),
      },
      {
        method: 'DELETE',
        pattern: /^\/workflows\/([^/]+)$/,
        populated: (m) => this.workflowStore.deleteWorkflow(m[1] ?? ''),
      },
      {
        method: 'PUT',
        pattern: /^\/workflows\/([^/]+)\/draft-graph$/,
        populated: () => WORKFLOW_DETAIL.draftVersion,
      },
      {
        method: 'POST',
        pattern: /^\/workflows\/([^/]+)\/clone$/,
        populated: (m) => this.workflowStore.cloneWorkflow(m[1] ?? workflowId),
      },
      {
        method: 'POST',
        pattern: /^\/workflows\/([^/]+)\/archive$/,
        populated: (m) => this.workflowStore.archiveWorkflow(m[1] ?? workflowId),
      },
      {
        method: 'GET',
        pattern: /^\/workflows\/([^/]+)\/triggers\/([^/]+)\/webhook$/,
        populated: (m) => ({
          workflowId: m[1] ?? workflowId,
          nodeId: m[2] ?? '01937a5e-0001-7000-8000-000000000001',
          namespace: 'default',
          path: 'orders/new',
          method: 'POST',
          url: webhookUrl('http://127.0.0.1:3000', 'default', 'orders/new'),
          hasToken: false,
          respond: 'immediately',
          hmac: false,
          published: true,
        }),
      },
      {
        method: 'POST',
        pattern: /^\/workflows\/([^/]+)\/triggers\/([^/]+)\/webhook\/token$/,
        populated: (m) => {
          const nid = m[2] ?? '01937a5e-0001-7000-8000-000000000001';
          return {
            nodeId: nid,
            token: `whsec_mock_${++this.seq}_0123456789abcdef0123456789abcdef`,
            issuedAt: new Date().toISOString(),
            info: {
              workflowId: m[1] ?? workflowId,
              nodeId: nid,
              namespace: 'default',
              path: 'orders/new',
              method: 'POST',
              url: webhookUrl('http://127.0.0.1:3000', 'default', 'orders/new'),
              hasToken: true,
              respond: 'immediately',
              hmac: false,
              published: true,
            },
          };
        },
      },
      {
        method: 'POST',
        pattern: /^\/workflows\/([^/]+)\/runs$/,
        populated: (m) => workflowRunFromRunView(this.startRun(m[1] ?? workflowId), null),
      },
      {
        method: 'GET',
        pattern: /^\/workflows\/([^/]+)\/runs$/,
        populated: (m) =>
          this.runs.filter((r) => r.routineId === m[1]).map((r) => workflowRunFromRunView(r, null)),
      },
      {
        method: 'GET',
        pattern: /^\/nodes$/,
        populated: () => NODE_CATALOG,
      },
      {
        method: 'GET',
        pattern: /^\/routines\/([^/]+)$/,
        populated: (m) => this.workflowStore.getRoutineLegacy(m[1] ?? ''),
        empty: () => notFound('сценарий'),
      },
      {
        method: 'DELETE',
        pattern: /^\/routines\/([^/]+)$/,
        populated: (m) => this.workflowStore.deleteWorkflow(m[1] ?? ''),
      },
      {
        method: 'PUT',
        pattern: /^\/routines\/([^/]+)\/draft-graph$/,
        populated: () => ROUTINE_DETAIL.draftVersion,
      },
      {
        method: 'POST',
        pattern: /^\/routines\/([^/]+)\/runs$/,
        populated: (m) => this.startRun(m[1] ?? workflowId),
      },
      { method: 'GET', pattern: /^\/runs$/, populated: () => this.runs },
      {
        method: 'GET',
        pattern: /^\/runs\/([^/]+)$/,
        populated: (m) => this.runs.find((r) => r.id === m[1]) ?? notFound('запуск'),
        empty: () => notFound('запуск'),
      },
      { method: 'GET', pattern: /^\/runs\/([^/]+)\/steps$/, populated: () => MOCK_RUN_STEPS },
      {
        method: 'GET',
        pattern: /^\/runs\/([^/]+)\/snapshots\/([^/]+)$/,
        populated: () => MOCK_SNAPSHOT,
        empty: () => notFound('снапшот'),
      },
      {
        method: 'GET',
        pattern: /^\/alerts$/,
        populated: (_m, req) => {
          const status = req.params.get('status');
          return status ? this.alerts.filter((a) => a.status === status) : this.alerts;
        },
      },
      {
        method: 'POST',
        pattern: /^\/alerts\/([^/]+)\/(actions|reply)$/,
        populated: (m) => {
          const alert = this.alerts.find((a) => a.id === m[1]);
          if (!alert) return notFound('алерт');
          alert.status = 'RESOLVED';
          this.emit('alert.updated', alert);
          return alert;
        },
      },
      { method: 'GET', pattern: /^\/devices$/, populated: () => MOCK_DEVICES },
      {
        // V3-11: выбор папки (FOLDER_PICK) в карточках запросов агента.
        method: 'GET',
        pattern: /^\/fs\/browse$/,
        populated: (_m, req) => {
          const current = req.params.get('path') ?? '/Users/owner';
          return {
            deviceId: MOCK_DEVICES[0]?.id ?? mockId(0),
            currentPath: current,
            parentPath: current === '/' ? null : current.replace(/\/[^/]+$/, '') || '/',
            roots: ['/Users/owner'],
            entries: ['Pictures', 'Documents', 'Downloads'].map((name) => ({
              name,
              path: `${current.replace(/\/$/, '')}/${name}`,
              kind: 'directory',
            })),
          };
        },
        empty: () => ({
          deviceId: MOCK_DEVICES[0]?.id ?? mockId(0),
          currentPath: '/Users/owner',
          parentPath: null,
          roots: ['/Users/owner'],
          entries: [],
        }),
      },
      { method: 'GET', pattern: /^\/chat\/threads$/, populated: () => this.threads },
      {
        // Тело — строгое V2 (`routineId`), как `CreateChatThreadRequestSchema` до V3-18.
        method: 'POST',
        pattern: /^\/chat\/threads$/,
        populated: (_m, req) => this.createThread(json(req)),
      },
      {
        method: 'PATCH',
        pattern: /^\/chat\/threads\/([^/]+)$/,
        populated: (m, req) => {
          const thread = this.threads.find((t) => t.id === m[1]);
          if (!thread) return notFound('тред');
          Object.assign(thread, json(req), { updatedAt: new Date().toISOString() });
          // Копия, как ответ сервера: иначе сигнал треда получит ту же ссылку и не обновится.
          return { ...thread };
        },
      },
      {
        method: 'GET',
        pattern: /^\/user-input-requests$/,
        populated: (_m, req) => {
          const status = req.params.get('status');
          return status
            ? this.inputRequests.filter((r) => r.status === status)
            : this.inputRequests;
        },
      },
      {
        method: 'POST',
        pattern: /^\/user-input-requests\/([^/]+)\/answer$/,
        populated: (m) => {
          const request = this.inputRequests.find((r) => r.id === m[1]);
          if (!request) return notFound('запрос ввода');
          request.status = 'ANSWERED';
          return request;
        },
      },
      {
        method: 'POST',
        pattern: /^\/user-input-requests\/([^/]+)\/secret$/,
        populated: (m) => {
          const request = this.inputRequests.find((r) => r.id === m[1]);
          if (!request) return notFound('запрос ввода');
          request.status = 'ANSWERED';
          return { secretId: mockId(++this.seq), last4: '••••' };
        },
      },
      {
        method: 'GET',
        pattern: /^\/chat\/threads\/([^/]+)\/messages$/,
        populated: (m) => {
          // V3-18: ответ в работе — воркер уже «напечатал» часть (дельта только в RAM).
          if (m[1] === MOCK_STREAM_THREAD_ID) {
            setTimeout(() => {
              this.emit('chat.stream.delta', {
                messageId: MOCK_STREAM_REPLY_ID,
                seq: 0,
                delta: MOCK_STREAM_PARTIAL,
              });
            }, 50);
          }
          return this.messages.filter((msg) => msg.threadId === m[1]);
        },
      },
      {
        method: 'POST',
        pattern: /^\/chat\/threads\/([^/]+)\/messages$/,
        populated: (m, req) => {
          const body = json(req);
          return this.postChat(
            m[1] ?? '',
            String(body['text'] ?? ''),
            Array.isArray(body['attachments']) ? (body['attachments'] as ChatAttachment[]) : [],
          );
        },
      },
      { method: 'GET', pattern: /^\/providers$/, populated: () => this.providers },
      {
        method: 'POST',
        pattern: /^\/providers$/,
        populated: (_m, req) => this.createProvider(json(req)),
      },
      {
        method: 'GET',
        pattern: /^\/providers\/local-discovery$/,
        populated: () => this.localDiscovery(),
      },
      {
        method: 'POST',
        pattern: /^\/providers\/magnitude\/test$/,
        populated: () => ({
          ok: true,
          latencyMs: 12,
          models: MOCK_LOCAL_DISCOVERY.find((d) => d.type === 'LM_STUDIO')?.models ?? [],
        }),
      },
      {
        method: 'GET',
        pattern: /^\/providers\/magnitude\/models$/,
        populated: () => MOCK_LOCAL_DISCOVERY.find((d) => d.type === 'LM_STUDIO')?.models ?? [],
      },
      {
        method: 'POST',
        pattern: /^\/providers\/([^/]+)\/check$/,
        populated: (m) => {
          const found = this.providers.find((p) => p.id === m[1]);
          if (!found) return { status: 404, code: 'PROVIDER_NOT_FOUND', message: 'Not found' };
          found.lastCheckOk = true;
          found.lastCheckAt = new Date().toISOString();
          return { ok: true, checkedAt: found.lastCheckAt, message: 'OK', provider: found };
        },
      },
      {
        method: 'GET',
        pattern: /^\/providers\/([^/]+)\/models$/,
        populated: (m) => this.providerModels(m[1] ?? ''),
      },
      { method: 'GET', pattern: /^\/model-profiles$/, populated: () => MOCK_MODEL_PROFILES },
      { method: 'GET', pattern: /^\/model-prices$/, populated: () => MOCK_MODEL_PRICES },
      {
        method: 'GET',
        pattern: /^\/usage\/summary$/,
        populated: () => MOCK_USAGE,
        empty: () => ({
          ...MOCK_USAGE,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalCacheReadTokens: 0,
          totalCacheWriteTokens: 0,
          totalCostUsd: 0,
          unknownCostCalls: 0,
          buckets: [],
        }),
      },
      { method: 'GET', pattern: /^\/token-budgets$/, populated: () => this.budgets },
      {
        method: 'PUT',
        pattern: /^\/token-budgets$/,
        populated: (_m, req) => this.putBudget(json(req)),
      },
      {
        method: 'DELETE',
        pattern: /^\/token-budgets\/([^/]+)$/,
        populated: (m) => {
          const index = this.budgets.findIndex((b) => b.budget.id === m[1]);
          if (index < 0) return notFound('бюджет');
          this.budgets.splice(index, 1);
          return null;
        },
      },
      { method: 'GET', pattern: /^\/cli-agents$/, populated: () => this.cliAgents },
      {
        method: 'PATCH',
        pattern: /^\/cli-agents\/([^/]+)$/,
        populated: (m, req) => {
          const agent = this.cliAgents.find((a) => a.id === m[1]);
          if (!agent) return notFound('cli-agent');
          Object.assign(agent, json(req));
          return agent;
        },
      },
      {
        method: 'GET',
        pattern: /^\/chat\/threads\/([^/]+)\/work$/,
        populated: (m) => ({ threadId: m[1], session: this.workSessions.get(m[1] ?? '') ?? null }),
      },
      { method: 'GET', pattern: /^\/publications$/, populated: () => this.publications },
      {
        method: 'POST',
        pattern: /^\/publications\/([^/]+)\/revert$/,
        populated: (m) => {
          const pub = this.publications.find((p) => p.id === m[1]);
          if (!pub) return notFound('публикация');
          if (pub.revertCommit) {
            return {
              status: 409,
              body: { error: { code: 'PUBLICATION_ALREADY_REVERTED', message: 'Уже откачена' } },
            };
          }
          pub.revertCommit = `ee${String(++this.seq).padStart(5, '0')}`;
          pub.revertedAt = new Date().toISOString();
          const inst = this.instructions.find(
            (i) => i.publicationId === pub.id || (pub.jobId !== null && i.agentJobId === pub.jobId),
          );
          if (inst) {
            inst.revertCommit = pub.revertCommit;
            this.emit('agent.instruction.updated', { ...inst });
          }
          return { publication: { ...pub }, revertCommit: pub.revertCommit };
        },
      },
      {
        method: 'GET',
        pattern: /^\/cli-agents\/([^/]+)\/models$/,
        populated: (m) => {
          const found = MOCK_CLI_AGENTS.find((a) => a.id === m[1]);
          if (!found) return notFound('cli-agent');
          return found.type === 'GEMINI_CLI'
            ? [
                { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' },
                { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)' },
                { id: 'gemini-4-flash', displayName: 'Gemini 4 Flash' },
                { id: 'gemini-pro-orchestrator-neon', displayName: 'Orchestrator (Neon)' },
              ]
            : found.authMode === 'local_provider'
              ? []
              : [
                  { id: 'claude-opus-5-5', displayName: 'Opus 5.5', contextWindow: 1_000_000 },
                  { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', contextWindow: 1_000_000 },
                  { id: 'claude-fable-5-2', displayName: 'Fable 5.2', contextWindow: 1_000_000 },
                  { id: 'claude-haiku-5-5', displayName: 'Haiku 5.5', contextWindow: 200_000 },
                ];
        },
      },
      {
        method: 'GET',
        pattern: /^\/integrations\/google\/accounts$/,
        populated: () => MOCK_GOOGLE_ACCOUNTS,
      },
      {
        method: 'GET',
        pattern: /^\/settings\/definitions$/,
        populated: () => MOCK_SETTING_DEFINITIONS,
      },
      { method: 'GET', pattern: /^\/settings\/values$/, populated: () => MOCK_SETTING_VALUES },
      {
        method: 'POST',
        pattern: /^\/sandbox\/eval$/,
        populated: (_m, req) => {
          const b = json(req);
          const code = String(b['code'] ?? '');
          const items = Array.isArray(b['items'])
            ? (b['items'] as Array<{ json: Record<string, unknown> }>)
            : [{ json: {} }];
          if (/while\s*\(\s*true\s*\)/.test(code)) {
            return {
              ok: false,
              error: {
                code: 'SANDBOX_TIMEOUT',
                message: 'Превышен таймаут выполнения в песочнице QuickJS',
              },
              logs: ['mock: interrupt triggered'],
              durationMs: 120,
            };
          }
          return {
            ok: true,
            items: items.map((entry, i) => ({
              json: { ...(entry.json ?? {}), sandboxed: true, index: i },
            })),
            logs: [`mock: quickjs processed ${items.length} item(s)`],
            durationMs: 9,
          };
        },
      },
      {
        method: 'GET',
        pattern: /^\/memory\/experience$/,
        populated: () => MOCK_EXPERIENCE,
        empty: () => ({ hits: [], mode: 'fallback' }),
      },
      {
        method: 'GET',
        pattern: /^\/agent-instructions$/,
        populated: () => this.instructions,
      },
      {
        method: 'GET',
        pattern: /^\/agent-instructions\/([^/]+)$/,
        populated: (m) => this.instructions.find((i) => i.id === m[1]) ?? notFound('инструкция'),
        empty: () => notFound('инструкция'),
      },
      {
        method: 'GET',
        pattern: /^\/agent-instructions\/([^/]+)\/log$/,
        populated: (m): AgentInstructionLogResponse | MockError => {
          const inst = this.instructions.find((i) => i.id === m[1]);
          if (!inst) return notFound('инструкция');
          if (inst.id === MOCK_INSTRUCTION_PUBLISHED_ID) {
            return {
              instructionId: inst.id,
              available: false,
              text: '',
              truncated: false,
              sizeBytes: 0,
            };
          }
          return { ...MOCK_INSTRUCTION_LOG, instructionId: inst.id };
        },
      },
      {
        method: 'POST',
        pattern: /^\/agent-instructions$/,
        populated: (_m, req) => this.createInstruction(json(req)),
      },
      {
        method: 'POST',
        pattern: /^\/agent-jobs\/([^/]+)\/messages$/,
        populated: (m, req) => {
          const jobId = m[1] ?? '';
          const b = json(req);
          const text = String(b['text'] ?? '').trim();
          const inst = this.instructions.find((i) => i.agentJobId === jobId);
          if (inst) {
            inst.resultSummary = `mock: применена доработка «${text.slice(0, 80)}» в ветке ${inst.gitBranch ?? 'feat/chat-work'}.`;
            inst.status = 'DEMO_READY';
            inst.jobStatus = 'READY_FOR_REVIEW';
            setTimeout(() => this.emit('agent.instruction.updated', { ...inst }), 50);
          }
          for (const [threadId, session] of this.workSessions) {
            if (session.jobId === jobId) {
              const next: ChatWorkSession = {
                ...session,
                filesChanged: session.filesChanged + 1,
                additions: session.additions + 6,
              };
              this.workSessions.set(threadId, next);
              setTimeout(() => this.emit('chat.work.updated', { threadId, session: next }), 50);
            }
          }
          return {
            id: mockId(++this.seq),
            jobId,
            role: 'user',
            kind: 'text',
            content: { text },
            createdAt: new Date().toISOString(),
          };
        },
      },
      {
        method: 'POST',
        pattern: /^\/agent-jobs\/([^/]+)\/gates$/,
        populated: (m) => {
          const jobId = m[1] ?? '';
          const res = { ...MOCK_INSTRUCTION_GATES, jobId };
          this.emit('agent.gates.result', res);
          return res;
        },
      },
      {
        method: 'POST',
        pattern: /^\/agent-jobs\/([^/]+)\/publish$/,
        populated: (m) => {
          const jobId = m[1] ?? '';
          const pub = this.closeWorkSession(jobId, true);
          const mergeCommit = pub?.mergeCommit ?? 'aa00777';
          const inst = this.instructions.find((i) => i.agentJobId === jobId);
          if (inst) {
            let effectivePub = pub;
            if (!effectivePub) {
              effectivePub = {
                id: mockId(++this.seq),
                jobId,
                kind: 'CHAT',
                jobKind: 'CHAT_WORK',
                branch: inst.gitBranch ?? 'feat/chat-instruction',
                title: inst.promptText.slice(0, 80),
                mergeCommit,
                publishedAt: new Date().toISOString(),
                revertCommit: null,
                revertedAt: null,
              };
              this.publications.unshift(effectivePub);
            }
            inst.status = 'PUBLISHED';
            inst.jobStatus = 'PUBLISHED';
            inst.publicationId = effectivePub.id;
            inst.mergeCommit = effectivePub.mergeCommit;
            this.emit('agent.instruction.updated', { ...inst });
          }
          this.emit('agent.publish.progress', { jobId, stage: 'gates', ok: true });
          this.emit('agent.publish.progress', { jobId, stage: 'merge', ok: true });
          this.emit('agent.publish.progress', { jobId, stage: 'done', ok: true });
          return { jobId, status: 'PUBLISHED', mergeCommit };
        },
      },
      {
        method: 'POST',
        pattern: /^\/agent-jobs\/([^/]+)\/discard$/,
        populated: (m) => {
          const jobId = m[1] ?? '';
          const inst = this.instructions.find((i) => i.agentJobId === jobId);
          if (inst) {
            inst.status = 'FAILED';
            inst.jobStatus = 'DISCARDED';
            this.emit('agent.instruction.updated', { ...inst });
          }
          this.closeWorkSession(jobId, false);
          return { discarded: true };
        },
      },
    ];
  }

  private createInstruction(body: Record<string, unknown>): AgentInstructionView {
    const now = new Date().toISOString();
    const id = mockId(++this.seq);
    const jobId = mockId(++this.seq);
    const chatSessionId = typeof body['chatSessionId'] === 'string' ? body['chatSessionId'] : null;
    const targetOrchestrator =
      typeof body['targetOrchestrator'] === 'string' ? body['targetOrchestrator'] : 'claude_cli';
    const promptText = String(body['promptText'] ?? 'Инструкция');
    const scopeType = (body['scopeType'] as ChatScopeTypeV3 | undefined) ?? 'PROJECT';
    const isWork = body['workMode'] === true;
    const branch = isWork
      ? `feat/chat-work-${String(this.seq).padStart(3, '0')}`
      : 'feat/chat-instruction';
    const created: AgentInstructionView = {
      id,
      tenantId: TENANT,
      namespace: typeof body['namespace'] === 'string' ? body['namespace'] : 'default',
      scopeType,
      scopeId: typeof body['scopeId'] === 'string' ? body['scopeId'] : null,
      workflowId: typeof body['workflowId'] === 'string' ? body['workflowId'] : null,
      chatSessionId,
      sourceMessageId: typeof body['sourceMessageId'] === 'string' ? body['sourceMessageId'] : null,
      promptText,
      targetOrchestrator,
      status: 'DEMO_READY',
      agentJobId: jobId,
      jobStatus: 'READY_FOR_REVIEW',
      gitBranch: branch,
      previewUrl: isWork ? `/preview/${jobId}/` : null,
      subagentRuns: [{ tool: 'rag_search', tier: 1, status: 'ok', durationMs: 32, costUsd: 0 }],
      logFileUri: `file:///tmp/elsync-logs/agent-jobs/${jobId}.log`,
      resultSummary: 'mock: правки подготовлены в новом worktree и доступны в превью.',
      error: null,
      createdAt: now,
      finishedAt: now,
    };
    this.instructions.unshift(created);
    if (chatSessionId && isWork) {
      this.workTurn(chatSessionId, jobId, branch);
    }
    if (chatSessionId) {
      const cardMsg: ChatMessage = {
        id: mockId(++this.seq),
        tenantId: TENANT,
        threadId: chatSessionId,
        role: 'assistant',
        status: 'COMPLETED',
        content: `Инструкция передана CLI-оркестратору (${targetOrchestrator}) в изолированный worktree.`,
        modelUsed: targetOrchestrator,
        cards: [{ type: 'agent_instruction', instructionId: id }],
        createdAt: now,
      };
      this.messages.push(cardMsg);
      setTimeout(() => this.emit('chat.message', cardMsg), 0);
    }
    return created;
  }

  /** Upsert бюджета по (scope, scopeId); расход новой записи — 0. */
  private putBudget(body: Record<string, unknown>): TokenBudgetStatus {
    const now = new Date().toISOString();
    const scope = (body['scope'] as TokenBudgetStatus['budget']['scope'] | undefined) ?? 'daily';
    const scopeId = typeof body['scopeId'] === 'string' ? body['scopeId'] : null;
    const limits = {
      maxTokens: typeof body['maxTokens'] === 'number' ? body['maxTokens'] : null,
      maxCostUsd: typeof body['maxCostUsd'] === 'string' ? body['maxCostUsd'] : null,
      warnRatio: typeof body['warnRatio'] === 'number' ? body['warnRatio'] : 0.8,
      onLimitAction: body['onLimitAction'] === 'switch_to_local' ? 'switch_to_local' : 'pause',
    } as const;
    const existing = this.budgets.find(
      (b) => b.budget.scope === scope && b.budget.scopeId === scopeId,
    );
    if (existing) {
      existing.budget = { ...existing.budget, ...limits, updatedAt: now };
      return existing;
    }
    const created: TokenBudgetStatus = {
      budget: {
        id: mockId(++this.seq),
        tenantId: TENANT,
        scope,
        scopeId,
        ...limits,
        createdAt: now,
        updatedAt: now,
      },
      usedTokens: 0,
      usedCostUsd: 0,
      ratio: 0,
      level: 'ok',
      windowStart: scope === 'daily' ? `${now.slice(0, 10)}T00:00:00.000Z` : null,
    };
    this.budgets.push(created);
    return created;
  }

  private createThread(body: Record<string, unknown>): ChatThread {
    const base = MOCK_CHAT_THREADS[0];
    if (!base) throw new Error('mock: нет базового треда');
    const now = new Date().toISOString();
    const routineId = typeof body['routineId'] === 'string' ? body['routineId'] : undefined;
    const thread: ChatThread = {
      id: mockId(++this.seq),
      tenantId: TENANT,
      title: typeof body['title'] === 'string' ? body['title'] : 'Новый диалог',
      target: (body['target'] as ChatThread['target'] | undefined) ?? base.target,
      ...(routineId && { routineId }),
      scopeType: 'PROJECT',
      createdAt: now,
      updatedAt: now,
    };
    this.threads.unshift(thread);
    return { ...thread };
  }

  private createProvider(body: Record<string, unknown>): AiProvider {
    const type = String(body['type'] ?? 'OPENAI_COMPAT') as ProviderType;
    const provider: AiProvider = {
      id: mockId(++this.seq),
      type,
      name: typeof body['name'] === 'string' ? body['name'] : type,
      baseUrl: typeof body['baseUrl'] === 'string' ? body['baseUrl'] : null,
      enabled: body['enabled'] !== false,
      apiKey: null,
      lastCheckAt: new Date().toISOString(),
      lastCheckOk: true,
    };
    this.providers.push(provider);
    return provider;
  }

  private localDiscovery(): LocalProviderDiscovery[] {
    return MOCK_LOCAL_DISCOVERY.map((d) => ({
      ...d,
      configuredProviderId: this.providers.find((p) => p.type === d.type)?.id ?? null,
    }));
  }

  /** Модели — по типу провайдера: у локальных — найденные автообнаружением, у Anthropic — облачные. */
  private providerModels(providerId: string): ProviderModelInfo[] | MockError {
    const provider = this.providers.find((p) => p.id === providerId);
    if (!provider) return notFound('провайдер');
    if (provider.type === 'ANTHROPIC') return MOCK_PROVIDER_MODELS;
    return MOCK_LOCAL_DISCOVERY.find((d) => d.type === provider.type)?.models ?? [];
  }

  /** Ветка WORK-сессии влита в main (публикация) или отменена — сессия треда закрыта. */
  private closeWorkSession(jobId: string, published: boolean): PublicationView | null {
    let createdPub: PublicationView | null = null;
    for (const [threadId, session] of this.workSessions) {
      if (session.jobId !== jobId) continue;
      this.workSessions.delete(threadId);
      if (published) {
        createdPub = {
          id: mockId(++this.seq),
          jobId,
          kind: 'CHAT',
          jobKind: 'CHAT_WORK',
          branch: session.branch,
          title: 'Правки из чата',
          mergeCommit: `aa${String(this.seq).padStart(5, '0')}`,
          publishedAt: new Date().toISOString(),
          revertCommit: null,
          revertedAt: null,
        };
        this.publications.unshift(createdPub);
      }
      this.emit('chat.work.updated', { threadId, session: null });
    }
    return createdPub;
  }

  /** Исполнение промпта в новом worktree: поднимает сессию ветки и превью. */
  private workTurn(threadId: string, jobId: string, branch: string): ChatWorkSession {
    const session: ChatWorkSession = {
      threadId,
      jobId,
      branch,
      status: 'READY_FOR_REVIEW',
      filesChanged: 2,
      additions: 24,
      deletions: 4,
      previewStatus: 'running',
      previewUrl: `/preview/${jobId}/`,
      previewError: null,
    };
    this.workSessions.set(threadId, session);
    setTimeout(() => this.emit('chat.work.updated', { threadId, session }), 20);
    return session;
  }

  private postChat(threadId: string, text: string, attachments: ChatAttachment[] = []): Json {
    const now = new Date().toISOString();
    const thread = this.threads.find((t) => t.id === threadId);
    // `/work` и `/read`: только режим треда, в ленту ничего не пишется (как сервер).
    const access = /^\/(work|read)$/i.exec(text.trim())?.[1]?.toLowerCase();
    if (thread && (access === 'work' || access === 'read')) {
      thread.accessMode = access;
      return { thread: { ...thread } };
    }
    const work = thread?.accessMode === 'work';
    const modelUsed = thread
      ? thread.target.type === 'provider'
        ? thread.target.modelId
        : (thread.target.modelId ?? thread.target.agent)
      : 'mock-model';
    const docs = attachments.map((a) => a.name).join(', ');
    const trimmed = text.trim();
    // V3-15: /команда в пульте → карточка запуска в ленте.
    const slashCmd = /^\/[a-z][a-z0-9-]*/i.exec(trimmed)?.[0];
    // V3-10: «покажи сценарий Ч/б фото» → карточка сценария в ленте пульта.
    const showWorkflow = !slashCmd && /(покажи|show).*(сценари|workflow)/i.test(text);
    const cmdRun = slashCmd ? this.startRun(WORKFLOW_ID) : null;
    const message: ChatMessage = {
      id: mockId(++this.seq),
      tenantId: TENANT,
      threadId,
      role: 'user',
      content: text,
      ...(attachments.length > 0 && { attachments }),
      status: 'COMPLETED',
      createdAt: now,
    };
    const reply: ChatMessage = {
      id: mockId(++this.seq),
      tenantId: TENANT,
      threadId,
      role: 'assistant',
      content: cmdRun
        ? `Запущено по команде ${slashCmd}: «${WORKFLOW_DETAIL.workflow.name}»`
        : showWorkflow
          ? `Сценарий «${WORKFLOW_DETAIL.workflow.name}» — карточка ниже: запуск, вкл/выкл, клон и граф.`
          : work
            ? `Подготовил список задач и промпт для «${text.slice(0, 80)}». Нажмите «Отдать на исполнение», чтобы модель выполнила изменения в новом git worktree.`
            : docs
              ? `mock: прочитал документы (${docs}) как данные. Пульт в режиме чтения.`
              : `mock: принято «${text.slice(0, 80)}». Пульт в режиме чтения.`,
      ...(cmdRun && { cards: [{ type: 'run' as const, workflowRunId: cmdRun.id }] }),
      ...(showWorkflow && { cards: [{ type: 'workflow' as const, workflowId: WORKFLOW_ID }] }),
      ...(!cmdRun &&
        !showWorkflow &&
        work && {
          cards: [
            {
              type: 'work_prompt' as const,
              title: `План: ${text.slice(0, 60)}`,
              tasks: [
                'Проверить затрагиваемые контракты и компоненты',
                'Внести изменения в изолированном git worktree',
                'Прогнать сборку и тесты перед публикацией в main',
              ],
              prompt: `Выполни задачу в изолированном git worktree: ${text}`,
            },
          ],
        }),
      status: 'COMPLETED',
      modelUsed,
      inputTokens:
        1_200 + Math.ceil((text.length + attachments.reduce((n, a) => n + a.text.length, 0)) / 4),
      outputTokens: 24,
      createdAt: now,
    };
    this.messages.push(message);
    if (cmdRun) {
      // /команда отвечает сразу (без модели), как сервер.
      this.messages.push(reply);
      return { message, reply };
    }
    // V3-18 DB-First: реплика `QUEUED` → дельты `chat.stream.delta` → один финальный `chat.message`.
    const queued: ChatMessage = {
      id: reply.id,
      tenantId: TENANT,
      threadId,
      role: 'assistant',
      content: '',
      status: 'QUEUED',
      modelUsed,
      createdAt: now,
    };
    this.messages.push(queued);
    this.streamReply(queued, reply);
    return { message, reply: queued };
  }

  /** Печать ответа по словам (как воркер `chat_realtime`), затем финальная реплика. */
  private streamReply(queued: ChatMessage, final: ChatMessage): void {
    const words = final.content.match(/\S+\s*/g) ?? [final.content];
    const step = 60;
    const start = this.config.latencyMs + 100;
    words.forEach((delta, seq) => {
      setTimeout(
        () => this.emit('chat.stream.delta', { messageId: queued.id, seq, delta }),
        start + seq * step,
      );
    });
    setTimeout(
      () => {
        const index = this.messages.findIndex((m) => m.id === queued.id);
        if (index >= 0) this.messages[index] = final;
        this.emit('chat.message', final);
      },
      start + words.length * step + 50,
    );
  }
}
