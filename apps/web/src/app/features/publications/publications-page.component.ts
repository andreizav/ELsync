import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { PublicationView } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';
import { ShellStoreService } from '../../core/shell-store.service';

/**
 * «Публикации»: все ветки, влитые в main (правки из чата `/work`, сценарии, узлы, настройки),
 * и безопасный откат — revert-коммит собирается во временном worktree, проходит гейты и только
 * потом вливается в main; при конфликте или красных гейтах main не меняется.
 */
@Component({
  selector: 'els-publications-page',
  imports: [TranslatePipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="h-full overflow-y-auto bg-[var(--el-bg-canvas)] p-4 text-[var(--el-text)] sm:p-6"
      data-testid="publications-page"
    >
      <div class="mx-auto flex max-w-4xl flex-col gap-4">
        <header class="flex flex-col gap-1">
          <h1 class="text-base font-semibold">{{ 'PUBLICATIONS.TITLE' | translate }}</h1>
          <p class="text-xs leading-relaxed text-[var(--el-text-muted)]">
            {{ 'PUBLICATIONS.SUBTITLE' | translate }}
          </p>
        </header>

        @if (loadError()) {
          <p class="text-xs text-[var(--el-danger)]" role="alert">
            {{ 'PUBLICATIONS.LOAD_FAILED' | translate }}
          </p>
        }

        <ul class="flex flex-col gap-2" data-testid="publications-list">
          @for (pub of items(); track pub.id) {
            <li
              class="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2.5 text-xs"
              data-testid="publication-item"
              [attr.data-reverted]="pub.revertCommit ? 'true' : 'false'"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <div class="flex min-w-0 items-center gap-2">
                  <span
                    class="shrink-0 rounded border border-[var(--el-border)] px-1.5 py-px text-[10px] text-[var(--el-text-muted)]"
                    >{{ 'PUBLICATIONS.KIND.' + pub.kind | translate }}</span
                  >
                  <span
                    class="truncate font-medium"
                    [class.line-through]="pub.revertCommit"
                    [class.text-[var(--el-text-muted)]]="pub.revertCommit"
                    >{{ pub.title }}</span
                  >
                </div>
                <div class="flex flex-wrap gap-x-3 text-[11px] text-[var(--el-text-muted)]">
                  <span class="font-mono">{{ pub.branch }}</span>
                  <span
                    >{{ 'PUBLICATIONS.COMMIT' | translate }}
                    <span class="font-mono">{{ pub.mergeCommit.slice(0, 7) }}</span></span
                  >
                  <span>{{ pub.publishedAt | date: 'dd.MM.yyyy HH:mm' }}</span>
                  @if (pub.revertedAt) {
                    <span class="text-[var(--el-danger)]">{{
                      'PUBLICATIONS.REVERTED_AT'
                        | translate: { date: (pub.revertedAt | date: 'dd.MM.yyyy HH:mm') }
                    }}</span>
                  }
                </div>
              </div>
              @if (pub.revertCommit) {
                <span class="text-[11px] text-[var(--el-text-muted)]">{{
                  'PUBLICATIONS.REVERTED' | translate
                }}</span>
              } @else {
                <button
                  type="button"
                  class="rounded-[var(--el-radius)] border px-2.5 py-1 disabled:opacity-50"
                  [class.border-[var(--el-danger)]]="confirmId() === pub.id"
                  [class.text-[var(--el-danger)]]="confirmId() === pub.id"
                  [class.border-[var(--el-border)]]="confirmId() !== pub.id"
                  data-testid="publication-revert"
                  [disabled]="revertingId() !== null"
                  (click)="revert(pub)"
                >
                  {{
                    (revertingId() === pub.id
                      ? 'PUBLICATIONS.REVERTING'
                      : confirmId() === pub.id
                        ? 'PUBLICATIONS.REVERT_CONFIRM'
                        : 'PUBLICATIONS.REVERT'
                    ) | translate
                  }}
                </button>
              }
            </li>
          } @empty {
            @if (loaded()) {
              <li
                class="rounded-[var(--el-radius)] border border-dashed border-[var(--el-border)] p-6 text-center text-xs text-[var(--el-text-muted)]"
                data-testid="publications-empty"
              >
                {{ 'PUBLICATIONS.EMPTY' | translate }}
              </li>
            }
          }
        </ul>
      </div>
    </section>
  `,
})
export class PublicationsPageComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);

  readonly items = signal<PublicationView[]>([]);
  readonly loaded = signal(false);
  readonly loadError = signal(false);
  /** Первый клик — подтверждение, второй — откат. */
  readonly confirmId = signal<string | null>(null);
  readonly revertingId = signal<string | null>(null);

  constructor() {
    void this.reload();
  }

  async reload(): Promise<void> {
    try {
      this.items.set(await this.api.listPublications());
      this.loadError.set(false);
    } catch {
      this.loadError.set(true);
    } finally {
      this.loaded.set(true);
    }
  }

  async revert(pub: PublicationView): Promise<void> {
    if (this.revertingId() !== null) return;
    if (this.confirmId() !== pub.id) {
      this.confirmId.set(pub.id);
      return;
    }
    this.confirmId.set(null);
    this.revertingId.set(pub.id);
    try {
      const res = await this.api.revertPublication(pub.id);
      this.items.update((all) => all.map((p) => (p.id === pub.id ? res.publication : p)));
      this.store.notify(this.translate.instant('PUBLICATIONS.REVERTED_TOAST'), 'info');
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    } finally {
      this.revertingId.set(null);
    }
  }
}
