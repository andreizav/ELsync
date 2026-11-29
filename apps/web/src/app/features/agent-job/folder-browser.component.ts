import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import type { FsBrowseResponse } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';

/** Папки сервера в пределах `ELSYNC_FS_ROOTS` (`GET /fs/browse`, §8.2) — выбор источника/приёмника. */
@Component({
  selector: 'els-folder-browser',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-xs"
    >
      <div class="flex items-center gap-2 border-b border-[var(--el-border)] px-2 py-1.5">
        <button
          type="button"
          class="rounded px-1.5 py-0.5 hover:bg-[var(--el-bg-overlay)] disabled:opacity-40"
          [disabled]="!listing()?.parentPath"
          (click)="go(listing()?.parentPath ?? undefined)"
        >
          ↑
        </button>
        <span class="min-w-0 flex-1 truncate font-mono" data-testid="fs-current-path">
          {{ listing()?.currentPath ?? '…' }}
        </span>
        <button
          type="button"
          data-testid="fs-pick-current"
          class="rounded bg-[var(--el-accent)] px-2 py-0.5 font-medium text-white disabled:opacity-40"
          [disabled]="!listing()"
          (click)="pickCurrent()"
        >
          {{ 'FS.PICK' | translate }}
        </button>
      </div>
      @if (error(); as message) {
        <p class="px-2 py-2 text-[var(--el-danger)]">{{ message }}</p>
      }
      <ul class="max-h-48 overflow-y-auto py-1" role="list">
        @for (entry of listing()?.entries ?? []; track entry.path) {
          @if (entry.kind === 'directory') {
            <li>
              <button
                type="button"
                class="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-[var(--el-bg-overlay)]"
                (click)="go(entry.path)"
              >
                <span aria-hidden="true">📁</span>{{ entry.name }}
              </button>
            </li>
          }
        } @empty {
          <li class="px-2 py-1 text-[var(--el-text-muted)]">{{ 'FS.EMPTY' | translate }}</li>
        }
      </ul>
    </div>
  `,
})
export class FolderBrowserComponent {
  private readonly api = inject(ApiService);
  readonly picked = output<{ path: string; deviceId: string }>();
  readonly listing = signal<FsBrowseResponse | null>(null);
  readonly error = signal<string | null>(null);

  constructor() {
    void this.go(undefined);
  }

  async go(path: string | undefined): Promise<void> {
    try {
      this.error.set(null);
      this.listing.set(await this.api.browseFs(path, this.listing()?.deviceId));
    } catch (error) {
      this.error.set(apiErrorMessage(error));
    }
  }

  pickCurrent(): void {
    const current = this.listing();
    if (current) this.picked.emit({ path: current.currentPath, deviceId: current.deviceId });
  }
}
