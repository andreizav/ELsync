import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  INLINE_JSON_LIMIT_BYTES,
  jsonByteSize,
  type IBinaryFileRef,
  type INodeExecutionData,
} from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { JsonTreeComponent } from './json-tree.component';

interface ByteSize {
  key: 'B' | 'KB' | 'MB';
  value: string;
}

function byteSize(bytes: number): ByteSize {
  if (bytes < 1024) return { key: 'B', value: String(bytes) };
  if (bytes < 1024 * 1024) return { key: 'KB', value: (bytes / 1024).toFixed(1) };
  return { key: 'MB', value: (bytes / 1024 / 1024).toFixed(1) };
}

function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

interface ItemView {
  index: number;
  item: INodeExecutionData;
  kind: string | null;
  jsonSize: ByteSize;
  jsonPercent: number;
  jsonEmpty: boolean;
  binaries: { name: string; ref: IBinaryFileRef; size: ByteSize; sha: string }[];
  lineage: { id: string; short: string; root: boolean }[];
}

/**
 * Инспектор батча ExecutionData V3 (V3-03): дерево `json`, бинарные вложения (размер, MIME,
 * SHA-256, Drive), `pairedItem`, `lineage`, `rootItemId`, узел-производитель.
 * Переиспользуется журналом шагов (V3-13) и пультом.
 */
@Component({
  selector: 'els-execution-data-viewer',
  imports: [TranslatePipe, JsonTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="text-xs" data-testid="exec-viewer">
      <header class="mb-2 flex items-center gap-2">
        <h3 class="text-sm font-semibold">{{ 'EXEC_DATA.TITLE' | translate }}</h3>
        <span class="rounded-full border border-[var(--el-border)] px-2 text-[10px]">{{
          'EXEC_DATA.COUNT' | translate: { count: views().length }
        }}</span>
      </header>

      @for (v of views(); track v.index) {
        <article
          class="mb-2 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)]"
          data-testid="exec-item"
          [attr.data-kind]="v.kind"
        >
          <header
            class="flex flex-wrap items-center gap-2 border-b border-[var(--el-border)] px-2.5 py-1.5"
          >
            <span class="font-semibold">{{
              'EXEC_DATA.ITEM' | translate: { index: v.index }
            }}</span>
            @if (v.kind) {
              <span
                class="rounded border border-[var(--el-accent)] px-1 text-[10px] text-[var(--el-accent)]"
                >{{ 'EXEC_DATA.KIND.' + v.kind | translate }}</span
              >
            }
            @if (v.item.pairedItem; as p) {
              <span class="text-[var(--el-text-muted)]" data-testid="exec-paired">{{
                'EXEC_DATA.PAIRED' | translate: { input: p.input ?? 0, item: p.item }
              }}</span>
            }
            @if (v.item.meta?.producedBy; as by) {
              <span class="ml-auto font-mono text-[var(--el-text-muted)]"
                >{{ by.nodeKey }}&#64;{{ by.nodeVersion }}</span
              >
            }
          </header>

          <div class="grid gap-2 p-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
            <div class="min-w-0">
              <div class="mb-1 flex items-center gap-2 text-[var(--el-text-muted)]">
                <span>json</span>
                <span
                  [class]="v.jsonPercent >= 80 ? 'text-[var(--el-demo)]' : ''"
                  data-testid="exec-json-size"
                  >{{
                    'EXEC_DATA.JSON_SIZE'
                      | translate
                        : {
                            size:
                              v.jsonSize.value +
                              ' ' +
                              ('EXEC_DATA.UNITS.' + v.jsonSize.key | translate),
                            percent: v.jsonPercent,
                          }
                  }}</span
                >
              </div>
              @if (v.jsonEmpty) {
                <p class="text-[var(--el-text-muted)]">{{ 'EXEC_DATA.JSON_EMPTY' | translate }}</p>
              } @else {
                <div class="max-h-64 overflow-auto font-mono leading-5">
                  <els-json-tree [value]="v.item.json" />
                </div>
              }
            </div>

            <div class="min-w-0 space-y-2">
              @if (v.binaries.length > 0) {
                <div>
                  <p class="mb-1 text-[var(--el-text-muted)]">
                    {{ 'EXEC_DATA.BINARY' | translate }}
                  </p>
                  @for (b of v.binaries; track b.name) {
                    <div
                      class="mb-1 rounded-[var(--el-radius)] border border-[var(--el-border)] p-2"
                      data-testid="exec-binary"
                    >
                      <div class="flex items-center gap-1.5">
                        <span aria-hidden="true">{{
                          b.ref.mimeType.startsWith('image/') ? '🖼' : '📄'
                        }}</span>
                        <span class="truncate font-medium" [title]="b.ref.fileName">{{
                          b.ref.fileName
                        }}</span>
                        <span class="ml-auto font-mono text-[10px] text-[var(--el-text-muted)]">{{
                          b.name
                        }}</span>
                      </div>
                      <div class="mt-1 flex flex-wrap gap-x-2 text-[var(--el-text-muted)]">
                        <span>{{ b.ref.mimeType }}</span>
                        <span
                          >{{ b.size.value }}
                          {{ 'EXEC_DATA.UNITS.' + b.size.key | translate }}</span
                        >
                        <span class="font-mono" [title]="b.ref.sha256">sha256 {{ b.sha }}</span>
                      </div>
                      <div
                        class="truncate font-mono text-[10px] text-[var(--el-text-muted)]"
                        [title]="b.ref.uri"
                      >
                        {{ b.ref.uri }}
                      </div>
                      @if (b.ref.remote; as remote) {
                        <span
                          class="mt-1 inline-block rounded border border-[var(--el-success)] px-1 text-[10px] text-[var(--el-success)]"
                          >{{ 'EXEC_DATA.REMOTE' | translate: { id: remote.fileId } }}</span
                        >
                      }
                    </div>
                  }
                </div>
              }

              @if (v.item.meta; as meta) {
                <div data-testid="exec-lineage">
                  <p class="mb-1 text-[var(--el-text-muted)]">
                    {{ 'EXEC_DATA.LINEAGE' | translate }}
                  </p>
                  <div class="flex flex-wrap items-center gap-1 font-mono text-[10px]">
                    @for (l of v.lineage; track l.id; let last = $last) {
                      <span
                        class="rounded border px-1"
                        [class]="
                          l.root
                            ? 'border-[var(--el-demo)] text-[var(--el-demo)]'
                            : 'border-[var(--el-border)]'
                        "
                        [title]="l.id"
                        >{{ l.short }}
                        @if (l.root) {
                          · {{ 'EXEC_DATA.ROOT' | translate }}
                        }
                      </span>
                      <span aria-hidden="true" class="text-[var(--el-text-muted)]">→</span>
                    }
                    <span
                      class="rounded border border-[var(--el-accent)] px-1 text-[var(--el-accent)]"
                      [title]="meta.itemId"
                      >{{ short(meta.itemId) }}
                      @if (meta.itemId === meta.rootItemId) {
                        · {{ 'EXEC_DATA.ROOT' | translate }}
                      }
                    </span>
                  </div>
                  @if (meta.labels; as labels) {
                    <div class="mt-1 flex flex-wrap gap-1">
                      @for (label of labelEntries(labels); track label[0]) {
                        <span class="rounded bg-[var(--el-bg-overlay)] px-1 text-[10px]"
                          >{{ label[0] }}={{ label[1] }}</span
                        >
                      }
                    </div>
                  }
                </div>
              } @else {
                <p class="text-[var(--el-text-muted)]">{{ 'EXEC_DATA.NO_META' | translate }}</p>
              }
            </div>
          </div>
        </article>
      } @empty {
        <p
          class="rounded-[var(--el-radius)] border border-dashed border-[var(--el-border)] p-4 text-center text-[var(--el-text-muted)]"
          data-testid="exec-empty"
        >
          {{ 'EXEC_DATA.EMPTY' | translate }}
        </p>
      }
    </section>
  `,
})
export class ExecutionDataViewerComponent {
  readonly items = input.required<INodeExecutionData[]>();

  readonly views = computed<ItemView[]>(() =>
    this.items().map((item, index) => {
      const bytes = jsonByteSize(item.json) ?? 0;
      const meta = item.meta;
      const chain = meta ? [...meta.lineage] : [];
      if (meta && chain[0] !== meta.rootItemId && meta.rootItemId !== meta.itemId) {
        chain.unshift(meta.rootItemId);
      }
      return {
        index,
        item,
        kind: meta?.kind ?? null,
        jsonSize: byteSize(bytes),
        jsonPercent: Math.min(100, Math.round((bytes / INLINE_JSON_LIMIT_BYTES) * 100)),
        jsonEmpty: Object.keys(item.json).length === 0,
        binaries: Object.entries(item.binary ?? {}).map(([name, ref]) => ({
          name,
          ref,
          size: byteSize(ref.sizeBytes),
          sha: `${ref.sha256.slice(0, 12)}…`,
        })),
        lineage: chain.map((id) => ({ id, short: shortId(id), root: id === meta?.rootItemId })),
      };
    }),
  );

  short(id: string): string {
    return shortId(id);
  }

  labelEntries(labels: Record<string, string | number | boolean>): [string, string][] {
    return Object.entries(labels).map(([k, v]) => [k, String(v)]);
  }
}
