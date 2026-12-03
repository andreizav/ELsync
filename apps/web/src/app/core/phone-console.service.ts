import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  AgentTaskItem,
  ChatThread,
  ConsoleRemoteCommand,
  ConsoleScreen,
} from '@elsync/shared';
import { consoleContextKey, consoleScreenId } from '@elsync/shared/console-core';
import { ApiService } from './api.service';
import { ShellStoreService } from './shell-store.service';

/** Вкладка внутри «телефона». Чат — всегда первая и не закрывается. */
export interface PhoneTab {
  id: string;
  screen: ConsoleScreen;
}

const CHAT_TAB: PhoneTab = { id: 'chat', screen: { kind: 'chat' } };
/** Не считая чата: старые вкладки вытесняются, чтобы полоса вкладок оставалась короткой. */
const MAX_EXTRA_TABS = 4;
const THREADS_STORAGE_KEY = 'elsync.console.threadByContext';
/** Явный «новый диалог» в контексте (не подхватывать последний тред автоматически). */
const NEW_THREAD = '__new__';

/**
 * Пульт-«телефон» (V3-11a): вкладки-экраны, видимость панели и тред по контексту навигации.
 * Хост `web_panel` контракта `ConsoleRemoteCommand` — устройство-пульт будет исполнять те же
 * команды (`open_screen`, `set_context`), поэтому всё состояние — сериализуемые экраны.
 */
@Injectable({ providedIn: 'root' })
export class PhoneConsoleService {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly storage = inject(DOCUMENT).defaultView?.localStorage ?? null;

  readonly tabs = signal<PhoneTab[]>([CHAT_TAB]);
  readonly activeTabId = signal<string>(CHAT_TAB.id);
  readonly activeTab = computed(
    () => this.tabs().find((t) => t.id === this.activeTabId()) ?? CHAT_TAB,
  );
  /** Десктоп ≥ 1280 px — панель закреплена справа; ниже — выезжает поверх контента. */
  readonly open = signal(true);

  readonly threads = signal<ChatThread[]>([]);
  readonly threadsError = signal(false);
  /** Подэкран чата: список сохранённых диалогов. */
  readonly showThreads = signal(false);
  /** В списке диалогов — архивные (по умолчанию скрыты). */
  readonly showArchived = signal(false);
  /** Подэкран чата: список текущих агентских задач. */
  readonly showTasks = signal(false);
  readonly tasks = signal<AgentTaskItem[]>([]);
  readonly tasksError = signal(false);
  private readonly threadByContext = signal<Record<string, string>>(this.readStored());

  readonly context = this.store.consoleContext;
  readonly contextKey = computed(() => consoleContextKey(this.context()));
  /** `routineId` нового треда: сценарий контекста WORKFLOW/NODE, иначе — без привязки. */
  readonly contextWorkflowId = computed(() => {
    const ctx = this.context();
    return ctx.scopeType === 'PROJECT' ? null : (ctx.workflowId ?? null);
  });

  /**
   * Тред текущего контекста: запомненный для этого ключа; иначе последний тред сценария
   * (WORKFLOW/NODE) или последний общий тред (обзор). Прочие разделы начинают с чистого листа.
   */
  readonly activeThread = computed<ChatThread | null>(() => {
    const remembered = this.threadByContext()[this.contextKey()];
    if (remembered === NEW_THREAD) return null;
    const list = this.threads();
    const byId = remembered ? list.find((t) => t.id === remembered) : undefined;
    if (byId) return byId;
    const ctx = this.context();
    if (ctx.scopeType !== 'PROJECT')
      return list.find((t) => t.routineId === ctx.workflowId) ?? null;
    if (ctx.surface === 'overview') return list.find((t) => !t.routineId) ?? null;
    return null;
  });

  /** Диалоги текущего контекста первыми, затем остальные. */
  readonly sortedThreads = computed(() => {
    const workflowId = this.contextWorkflowId();
    const archived = this.showArchived();
    const list = this.threads().filter((t) => (t.archivedAt !== undefined) === archived);
    if (!workflowId) return list;
    return [
      ...list.filter((t) => t.routineId === workflowId),
      ...list.filter((t) => t.routineId !== workflowId),
    ];
  });

  /** Количество архивных диалогов (для подписи переключателя). */
  readonly archivedCount = computed(
    () => this.threads().filter((t) => t.archivedAt !== undefined).length,
  );

  async loadTasks(): Promise<void> {
    try {
      this.tasks.set(await this.api.listAgentTasks());
      this.tasksError.set(false);
    } catch {
      this.tasksError.set(true);
    }
  }

  /** Отмена/удаление задачи: отбрасывает worktree и ветку, задача уходит из списка. */
  async discardTask(jobId: string): Promise<void> {
    await this.api.discardJob(jobId);
    this.tasks.update((prev) => prev.filter((t) => t.id !== jobId));
  }

  /** Архивирует диалог или возвращает его из архива. */
  async setThreadArchived(thread: ChatThread, archived: boolean): Promise<void> {
    const updated = await this.api.updateChatThread(thread.id, { archived });
    this.onThreadUpdated(updated);
  }

  /** Удаляет диалог; если он был открыт в этом контексте — переходим к новому диалогу. */
  async deleteThread(thread: ChatThread): Promise<void> {
    await this.api.deleteChatThread(thread.id);
    this.threads.update((prev) => prev.filter((t) => t.id !== thread.id));
    if (
      this.activeThread()?.id === thread.id ||
      this.threadByContext()[this.contextKey()] === thread.id
    ) {
      this.remember(NEW_THREAD);
    }
  }

  async loadThreads(): Promise<void> {
    try {
      this.threads.set(await this.api.listChatThreads());
      this.threadsError.set(false);
    } catch {
      this.threads.set([]);
      this.threadsError.set(true);
    }
  }

  /** Открыть (или активировать) экран-вкладку и показать панель. */
  openScreen(screen: ConsoleScreen, options: { activate?: boolean; reveal?: boolean } = {}): void {
    const id = consoleScreenId(screen);
    if (id !== CHAT_TAB.id && !this.tabs().some((t) => t.id === id)) {
      this.tabs.update((prev) => {
        const extra = prev.filter((t) => t.id !== CHAT_TAB.id);
        const kept = extra.length >= MAX_EXTRA_TABS ? extra.slice(1) : extra;
        return [CHAT_TAB, ...kept, { id, screen }];
      });
    }
    if (options.activate ?? true) {
      this.activeTabId.set(id);
      if (id === CHAT_TAB.id) this.showThreads.set(false);
    }
    if (options.reveal ?? true) this.open.set(true);
  }

  closeTab(id: string): void {
    if (id === CHAT_TAB.id) return;
    const tabs = this.tabs();
    const index = tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    this.tabs.set(tabs.filter((t) => t.id !== id));
    if (this.activeTabId() === id) this.activeTabId.set(tabs[index - 1]?.id ?? CHAT_TAB.id);
  }

  showChat(): void {
    this.openScreen(CHAT_TAB.screen);
  }

  toggle(next?: boolean): void {
    this.open.set(next ?? !this.open());
  }

  /** Исполнение команды хоста пульта (тот же контракт получит устройство-пульт). */
  execute(command: ConsoleRemoteCommand): void {
    if (command.type === 'open_screen') this.openScreen(command.screen);
    else void this.store.setConsoleContext(command.context);
  }

  selectThread(threadId: string | null): void {
    this.remember(threadId ?? NEW_THREAD);
    this.showThreads.set(false);
  }

  onThreadCreated(thread: ChatThread): void {
    this.threads.update((prev) => [thread, ...prev.filter((t) => t.id !== thread.id)]);
    this.remember(thread.id);
  }

  onThreadUpdated(thread: ChatThread): void {
    this.threads.update((prev) => prev.map((t) => (t.id === thread.id ? thread : t)));
  }

  private remember(value: string): void {
    const next = { ...this.threadByContext(), [this.contextKey()]: value };
    this.threadByContext.set(next);
    try {
      this.storage?.setItem(THREADS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // приватный режим/квота: выбор треда живёт до перезагрузки — это только UI-предпочтение
    }
  }

  private readStored(): Record<string, string> {
    try {
      const raw = this.storage?.getItem(THREADS_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
      );
    } catch {
      return {};
    }
  }
}
