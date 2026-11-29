import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { ElementCatalogItem, ElementKind } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { I18nService } from '../core/i18n.service';
import { ShellStoreService } from '../core/shell-store.service';

@Component({
  selector: 'els-catalog-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.CATALOG_TITLE' | translate }}
    </h1>
    <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-[26rem] max-w-2xl">
      <div class="flex flex-wrap items-center gap-2">
        @for (kind of kinds; track kind) {
          <button
            type="button"
            class="rounded-[var(--el-radius)] border px-2.5 py-1 text-xs font-medium"
            [class.border-[var(--el-accent)]]="filterKind() === kind"
            [class.bg-[rgba(47,129,247,0.16)]]="filterKind() === kind"
            [class.border-[var(--el-border)]]="filterKind() !== kind"
            (click)="filterKind.set(kind)"
          >
            {{
              (kind === 'ALL' ? 'DIALOGS.CATALOG_FILTER_ALL' : 'ELEMENT_KIND.' + kind) | translate
            }}
          </button>
        }
        <search class="ml-auto flex-1 min-w-40">
          <label for="catalog-search" class="visually-hidden">
            {{ 'TOPBAR.SEARCH_ELEMENTS' | translate }}
          </label>
          <input
            id="catalog-search"
            type="search"
            [value]="searchQuery()"
            (input)="onSearch($event)"
            [placeholder]="'TOPBAR.SEARCH_ELEMENTS' | translate"
            class="w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--el-text)]"
          />
        </search>
      </div>

      <ul class="flex max-h-80 flex-col gap-2 overflow-y-auto pr-1">
        @for (item of filtered(); track item.manifest.key + '@' + item.manifest.version) {
          <li
            class="flex items-start justify-between gap-3 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span class="truncate text-sm font-medium text-[var(--el-text)]">
                  {{ i18n.localizedText(item.manifest.name, item.manifest.key) }}
                </span>
                <span class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px]">
                  {{ 'STATUS.' + item.status | translate }}
                </span>
              </div>
              <p class="mt-0.5 font-mono text-xs text-[var(--el-text-muted)]">
                {{ item.manifest.key }}@{{ item.manifest.version }}
              </p>
              <p class="mt-1 text-xs text-[var(--el-text-muted)]">
                {{ i18n.localizedText(item.manifest.description) }}
              </p>
            </div>
            @if (canAdd()) {
              <button
                type="button"
                class="shrink-0 rounded-[var(--el-radius)] border border-[var(--el-accent)] px-2.5 py-1 text-xs text-[var(--el-accent)] hover:bg-[rgba(47,129,247,0.12)]"
                (click)="dialogRef.close(item)"
              >
                {{ 'DIALOGS.ELEMENT_ADD_TO_CANVAS' | translate }}
              </button>
            }
          </li>
        } @empty {
          <li class="py-6 text-center text-xs text-[var(--el-text-muted)]">
            {{ 'TOPBAR.NO_ELEMENTS' | translate }}
          </li>
        }
      </ul>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="dialogRef.close()">
        {{ 'DIALOGS.CLOSE' | translate }}
      </button>
    </mat-dialog-actions>
  `,
})
export class CatalogDialogComponent {
  readonly dialogRef = inject(MatDialogRef<CatalogDialogComponent>);
  private readonly store = inject(ShellStoreService);
  readonly i18n = inject(I18nService);

  readonly kinds: readonly ('ALL' | ElementKind)[] = ['ALL', 'SOURCE', 'MANIPULATOR', 'RECEIVER'];
  readonly filterKind = signal<'ALL' | ElementKind>('ALL');
  readonly searchQuery = signal('');

  readonly canAdd = computed(() => {
    const detail = this.store.activeRoutineDetail();
    return Boolean(detail && detail.routine.status !== 'ARCHIVED');
  });

  readonly filtered = computed(() => {
    const kind = this.filterKind();
    const q = this.searchQuery().trim().toLowerCase();
    return this.store.elements().filter((item) => {
      if (kind !== 'ALL' && item.manifest.kind !== kind) return false;
      if (!q) return true;
      const name = this.i18n.localizedText(item.manifest.name, item.manifest.key).toLowerCase();
      return name.includes(q) || item.manifest.key.toLowerCase().includes(q);
    });
  });

  onSearch(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.searchQuery.set(target?.value ?? '');
  }
}

@Component({
  selector: 'els-element-detail-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ i18n.localizedText(item.manifest.name, item.manifest.key) }}
    </h1>
    <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-80 max-w-lg">
      <div class="flex items-center gap-2 text-xs text-[var(--el-text-muted)]">
        <span class="font-mono">{{ item.manifest.key }}@{{ item.manifest.version }}</span>
        <span
          class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px] text-[var(--el-text)]"
        >
          {{ 'STATUS.' + item.status | translate }}
        </span>
      </div>
      <p class="text-sm text-[var(--el-text)]">
        {{ i18n.localizedText(item.manifest.description) }}
      </p>
      <div class="grid grid-cols-2 gap-2 text-xs">
        <div
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2"
        >
          <div class="text-[var(--el-text-muted)]">
            {{ 'DIALOGS.ELEMENT_INPUT_KINDS' | translate }}
          </div>
          <div class="mt-1 font-mono text-[var(--el-text)]">
            {{
              item.manifest.inputKinds.length
                ? item.manifest.inputKinds.join(', ')
                : ('COMMON.NONE' | translate)
            }}
          </div>
        </div>
        <div
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2"
        >
          <div class="text-[var(--el-text-muted)]">
            {{ 'DIALOGS.ELEMENT_OUTPUT_KINDS' | translate }}
          </div>
          <div class="mt-1 font-mono text-[var(--el-text)]">
            {{
              item.manifest.outputKinds.length
                ? item.manifest.outputKinds.join(', ')
                : ('COMMON.NONE' | translate)
            }}
          </div>
        </div>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="gap-2">
      <button mat-button type="button" (click)="dialogRef.close(false)">
        {{ 'DIALOGS.CLOSE' | translate }}
      </button>
      @if (canAdd()) {
        <button
          mat-flat-button
          type="button"
          class="!bg-[var(--el-accent)] !text-white"
          (click)="dialogRef.close(true)"
        >
          {{ 'DIALOGS.ELEMENT_ADD_TO_CANVAS' | translate }}
        </button>
      }
    </mat-dialog-actions>
  `,
})
export class ElementDetailDialogComponent {
  readonly dialogRef = inject(MatDialogRef<ElementDetailDialogComponent>);
  readonly item = inject<ElementCatalogItem>(MAT_DIALOG_DATA);
  private readonly store = inject(ShellStoreService);
  readonly i18n = inject(I18nService);

  canAdd(): boolean {
    const detail = this.store.activeRoutineDetail();
    return Boolean(detail && detail.routine.status !== 'ARCHIVED');
  }
}
