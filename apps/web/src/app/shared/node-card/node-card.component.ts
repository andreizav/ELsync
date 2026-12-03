import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import {
  nodeToolName,
  type DeliveryReceipt,
  type NodeCatalogItem,
  type NodeKind,
  type TriggerActivation,
} from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { I18nService } from '../../core/i18n.service';

const KIND_COLOR: Record<NodeKind, string> = {
  TRIGGER: 'var(--el-success)',
  ACTION: 'var(--el-accent)',
  DESTINATION: 'var(--el-demo)',
};

/**
 * Карточка узла V3 (V3-04): вид, ключ/версия, входные и выходные порты (If: true/false,
 * Merge: 2 входа), публикация Action (MCP / API / private|marketplace, opt-in),
 * активация TRIGGER и квитанция `DeliveryReceipt` у DESTINATION.
 */
@Component({
  selector: 'els-node-card',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article
      class="flex h-full flex-col rounded-[var(--el-radius)] border border-[var(--el-border)] border-l-4 bg-[var(--el-bg-canvas)] text-xs"
      [style.border-left-color]="color()"
      data-testid="node-card"
      [attr.data-kind]="manifest().kind"
      [attr.data-key]="manifest().key"
    >
      <header class="border-b border-[var(--el-border)] px-3 py-2">
        <div class="flex items-center gap-2">
          <span
            class="rounded px-1.5 text-[10px] font-semibold uppercase"
            [style.color]="color()"
            [style.border]="'1px solid ' + color()"
            >{{ 'NODE_V3.KIND.' + manifest().kind | translate }}</span
          >
          <span class="truncate text-sm font-semibold">{{
            i18n.localizedText(manifest().name, manifest().key)
          }}</span>
          <span class="ml-auto rounded border border-[var(--el-border)] px-1 text-[10px]">{{
            'STATUS.' + item().status | translate
          }}</span>
        </div>
        <div class="mt-0.5 font-mono text-[var(--el-text-muted)]">
          {{ manifest().key }}&#64;{{ manifest().version }}
        </div>
      </header>

      <div class="grid grid-cols-2 gap-2 px-3 py-2" data-testid="node-ports">
        <div>
          <p class="mb-1 text-[var(--el-text-muted)]">{{ 'NODE_V3.INPUTS' | translate }}</p>
          @for (p of manifest().inputPorts; track p.name) {
            <div
              class="flex items-center gap-1.5"
              data-testid="node-port-in"
              [attr.data-port]="p.name"
            >
              <span class="h-2.5 w-2.5 rounded-full border-2" [style.border-color]="color()"></span>
              <span>{{ i18n.localizedText(p.label, p.name) }}</span>
              <span class="font-mono text-[10px] text-[var(--el-text-muted)]">{{ p.name }}</span>
            </div>
          } @empty {
            <span class="text-[var(--el-text-muted)]">—</span>
          }
        </div>
        <div class="text-right">
          <p class="mb-1 text-[var(--el-text-muted)]">{{ 'NODE_V3.OUTPUTS' | translate }}</p>
          @for (p of manifest().outputPorts; track p.name) {
            <div
              class="flex items-center justify-end gap-1.5"
              data-testid="node-port-out"
              [attr.data-port]="p.name"
            >
              <span class="font-mono text-[10px] text-[var(--el-text-muted)]">{{ p.name }}</span>
              <span>{{ i18n.localizedText(p.label, p.name) }}</span>
              <span class="h-2.5 w-2.5 rounded-full" [style.background]="color()"></span>
            </div>
          } @empty {
            <span class="text-[var(--el-text-muted)]">—</span>
          }
        </div>
      </div>

      <div class="mt-auto space-y-1.5 border-t border-[var(--el-border)] px-3 py-2">
        <div class="flex flex-wrap items-center gap-1" data-testid="node-badges">
          @if (manifest().kind === 'ACTION') {
            @if (manifest().exposure.asMcp) {
              <span [class]="badge" data-badge="mcp" [title]="toolName() ?? ''">MCP</span>
            }
            @if (manifest().exposure.asApi) {
              <span [class]="badge" data-badge="api">API</span>
            }
            <span [class]="badge" [attr.data-badge]="manifest().exposure.visibility">{{
              manifest().exposure.visibility
            }}</span>
            @if (!manifest().exposure.asMcp && !manifest().exposure.asApi) {
              <span class="text-[var(--el-text-muted)]">{{ 'NODE_V3.CLOSED' | translate }}</span>
            }
          }
          <span [class]="badge" data-badge="exec">{{ manifest().executionModel }}</span>
          @for (kind of manifest().outputKinds; track kind) {
            <span class="text-[10px] text-[var(--el-text-muted)]">{{ kind }}</span>
          }
        </div>

        @if (toolName(); as tool) {
          <div class="font-mono text-[10px] text-[var(--el-text-muted)]">
            {{ 'NODE_V3.MCP_TOOL' | translate }}: {{ tool }}
          </div>
        }

        @if (activation(); as a) {
          <div data-testid="node-activation">
            <span class="text-[var(--el-text-muted)]">{{ 'NODE_V3.ACTIVATION' | translate }}:</span
            >&#32;
            <span class="font-mono">{{ activationText(a) }}</span>
          </div>
        }

        @if (receipt(); as r) {
          <div
            class="rounded-[var(--el-radius)] border p-2"
            [class]="r.verified ? 'border-[var(--el-success)]' : 'border-[var(--el-demo)]'"
            data-testid="node-receipt"
            [attr.data-verified]="r.verified"
          >
            <div class="flex items-center gap-2">
              <span class="font-semibold">{{ 'NODE_V3.RECEIPT.TITLE' | translate }}</span>
              <span
                class="ml-auto"
                [class]="r.verified ? 'text-[var(--el-success)]' : 'text-[var(--el-demo)]'"
                >{{
                  (r.verified ? 'NODE_V3.RECEIPT.VERIFIED' : 'NODE_V3.RECEIPT.NOT_VERIFIED')
                    | translate
                }}</span
              >
            </div>
            <div class="mt-1 truncate font-mono text-[10px]" [title]="r.ref">
              {{ r.provider }} · {{ r.ref }}
            </div>
            @if (r.sha256; as sha) {
              <div class="font-mono text-[10px] text-[var(--el-text-muted)]" [title]="sha">
                sha256 {{ sha.slice(0, 16) }}…
              </div>
            }
          </div>
        }
      </div>
    </article>
  `,
})
export class NodeCardComponent {
  readonly i18n = inject(I18nService);

  readonly item = input.required<NodeCatalogItem>();
  readonly activation = input<TriggerActivation | null>(null);
  readonly receipt = input<DeliveryReceipt | null>(null);

  readonly manifest = computed(() => this.item().manifest);
  readonly color = computed(() => KIND_COLOR[this.manifest().kind]);
  readonly toolName = computed(() => nodeToolName(this.manifest()));
  readonly badge =
    'rounded border border-[var(--el-border)] bg-[var(--el-bg-overlay)] px-1.5 text-[10px] font-medium';

  activationText(a: TriggerActivation): string {
    switch (a.mode) {
      case 'manual':
        return 'manual';
      case 'watch':
        return `watch${a.debounceMs !== undefined ? ` · ${a.debounceMs} ms` : ''}`;
      case 'poll':
        return `poll · ${a.pollSec} s`;
      case 'schedule':
        return `cron ${a.cron} (${a.tz})`;
      case 'webhook':
        return `${a.method} /webhooks/…/${a.path}`;
      case 'chat_command':
        return a.command;
      case 'event':
        return `event · ${a.channel}`;
    }
  }
}
