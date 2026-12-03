import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import type { GraphNodeV3 } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';
import { I18nService } from '../../core/i18n.service';
import { PhoneConsoleService } from '../../core/phone-console.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { JsonTreeComponent } from '../../shared/execution-data-viewer/json-tree.component';
import { QuickJsInspectorComponent } from '../workflows/quickjs-inspector.component';
import { WebhookInspectorComponent } from '../workflows/webhook-inspector.component';

/** Узлы-коннекторы мессенджеров: вход по QR (контракты-заглушки V3-15, коннекторы — Фаза 3). */
const QR_CONNECTORS = new Set(['whatsapp.baileys.trigger', 'telegram.teleproto.trigger']);

type Connection = 'qr' | 'webhook' | 'quickjs' | 'none';

export function nodeConnection(nodeKey: string): Connection {
  if (QR_CONNECTORS.has(nodeKey)) return 'qr';
  if (nodeKey === 'webhook.http.trigger') return 'webhook';
  if (nodeKey === 'code.quickjs.action') return 'quickjs';
  return 'none';
}

/**
 * Экран узла в пульте (V3-11a): всё для подключения — QR мессенджера, URL/curl вебхука,
 * проверка QuickJS — и текущие настройки узла (только чтение; правка — в инспекторе холста).
 */
@Component({
  selector: 'els-phone-node-screen',
  imports: [TranslatePipe, JsonTreeComponent, WebhookInspectorComponent, QuickJsInspectorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex h-full flex-col gap-4 overflow-y-auto px-4 pb-4 text-xs"
      data-testid="phone-node-screen"
    >
      <header class="flex flex-col gap-0.5 pt-1">
        <h2 class="text-base font-semibold text-[var(--el-text)]">
          {{ node()?.label ?? title() ?? nodeKey() }}
        </h2>
        <p class="font-mono text-[11px] text-[var(--el-text-muted)]">{{ nodeKey() }}</p>
        @if (catalogName(); as name) {
          <p class="text-[var(--el-text-muted)]">{{ name }}</p>
        }
      </header>

      <section class="flex flex-col gap-2">
        <h3 class="text-[11px] font-medium uppercase tracking-wide text-[var(--el-text-muted)]">
          {{ 'PHONE.NODE_CONNECTION' | translate }}
        </h3>
        @switch (connection()) {
          @case ('qr') {
            <div class="flex flex-col items-center gap-3 rounded-2xl bg-[var(--el-bg-canvas)] p-5">
              <div
                class="flex aspect-square w-44 items-center justify-center rounded-xl border border-dashed border-[var(--el-border)] text-center text-[11px] text-[var(--el-text-muted)]"
                data-testid="phone-node-qr"
              >
                {{ 'PHONE.QR_WAITING' | translate }}
              </div>
              <p
                class="text-center text-[11px] text-[var(--el-text-muted)]"
                data-testid="event-trigger-stub-notice"
              >
                {{ 'WEBHOOK.EVENT_STUB_NOTICE' | translate }}
              </p>
            </div>
          }
          @case ('webhook') {
            <els-webhook-inspector [workflowId]="workflowId()" [nodeId]="nodeId()" />
          }
          @case ('quickjs') {
            <els-quickjs-inspector [initialCode]="quickJsCode()" />
          }
          @default {
            <p class="text-[var(--el-text-muted)]">{{ 'PHONE.NODE_NO_CONNECTION' | translate }}</p>
          }
        }
      </section>

      <section class="flex flex-col gap-2">
        <h3 class="text-[11px] font-medium uppercase tracking-wide text-[var(--el-text-muted)]">
          {{ 'PHONE.NODE_CONFIG' | translate }}
        </h3>
        @if (error(); as message) {
          <p class="text-[var(--el-danger)]" role="alert">{{ message }}</p>
        } @else if (node(); as current) {
          <div class="rounded-2xl bg-[var(--el-bg-canvas)] p-3" data-testid="phone-node-config">
            <els-json-tree [value]="current.config" />
          </div>
        } @else if (loaded()) {
          <p class="text-[var(--el-text-muted)]">{{ 'PHONE.NODE_NOT_IN_GRAPH' | translate }}</p>
        } @else {
          <p class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</p>
        }
      </section>

      <button
        type="button"
        class="mt-auto rounded-full bg-[var(--el-accent)] px-4 py-2 text-xs font-medium text-white hover:brightness-110"
        data-testid="phone-node-ask"
        (click)="phone.showChat()"
      >
        {{ 'PHONE.ASK_ABOUT_NODE' | translate }}
      </button>
    </div>
  `,
})
export class PhoneNodeScreenComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly i18n = inject(I18nService);
  readonly phone = inject(PhoneConsoleService);

  readonly workflowId = input.required<string>();
  readonly nodeId = input.required<string>();
  readonly nodeKey = input.required<string>();
  readonly title = input<string | null>(null);

  readonly node = signal<GraphNodeV3 | null>(null);
  readonly error = signal<string | null>(null);
  readonly loaded = signal(false);
  readonly connection = computed(() => nodeConnection(this.nodeKey()));
  readonly quickJsCode = computed(() => {
    const code = (this.node()?.config as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? code : null;
  });
  readonly catalogName = computed(() => {
    const item = this.store.nodes().find((n) => n.manifest.key === this.nodeKey());
    return item ? this.i18n.localizedText(item.manifest.name, item.manifest.key) : null;
  });

  constructor() {
    effect(() => {
      void this.load(this.workflowId(), this.nodeId());
    });
  }

  private async load(workflowId: string, nodeId: string): Promise<void> {
    this.error.set(null);
    this.loaded.set(false);
    try {
      const active = this.store.activeWorkflowDetail();
      const detail =
        active?.workflow.id === workflowId ? active : await this.api.getWorkflow(workflowId);
      const version = detail.draftVersion ?? detail.publishedVersion;
      if (this.workflowId() !== workflowId || this.nodeId() !== nodeId) return;
      this.node.set(version?.graph.nodes.find((n) => n.id === nodeId) ?? null);
      this.loaded.set(true);
    } catch (error) {
      this.error.set(apiErrorMessage(error));
    }
  }
}
