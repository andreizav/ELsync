import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { SettingDefinition, SettingValueView } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { I18nService } from '../../../core/i18n.service';
import { apiErrorMessage } from '../../../core/api-error';
import { DialogsService } from '../../../dialogs/dialogs.service';

interface Row {
  definition: SettingDefinition;
  value: SettingValueView | undefined;
}

/**
 * Дополнительные настройки (§14.5): динамические `SettingDefinition`, сгруппированные по `group`.
 * Секрет показывается только маской `••••last4`, новое значение уходит в сервер и сразу стирается.
 */
@Component({
  selector: 'els-additional-tab',
  imports: [FormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (group of groups(); track group.name) {
      <section class="mb-4">
        <h3 class="mb-2 text-xs font-semibold uppercase text-[var(--el-text-muted)]">
          {{ group.name }}
        </h3>
        <div class="flex flex-col gap-2 text-xs">
          @for (row of group.rows; track row.definition.key) {
            <div
              class="grid grid-cols-1 items-center gap-2 md:grid-cols-3"
              [attr.data-setting-key]="row.definition.key"
            >
              <label [for]="'setting-' + row.definition.key">
                {{ row.definition.label[lang()] }}
                @if (row.definition.required) {
                  <span class="text-[var(--el-danger)]">*</span>
                }
                @if (row.definition.help; as help) {
                  <span class="block text-[11px] text-[var(--el-text-muted)]">{{
                    help[lang()]
                  }}</span>
                }
              </label>
              @switch (row.definition.type) {
                @case ('secret') {
                  <input
                    [id]="'setting-' + row.definition.key"
                    type="password"
                    autocomplete="off"
                    class="els-input font-mono"
                    data-testid="setting-secret-input"
                    [placeholder]="
                      row.value?.secret?.masked ?? ('SETTINGS.ADDITIONAL.NOT_SET' | translate)
                    "
                    [(ngModel)]="edits[row.definition.key]"
                  />
                }
                @case ('boolean') {
                  <input
                    [id]="'setting-' + row.definition.key"
                    type="checkbox"
                    [checked]="row.value?.value === true"
                    (change)="edits[row.definition.key] = $any($event.target).checked"
                  />
                }
                @case ('select') {
                  <select
                    [id]="'setting-' + row.definition.key"
                    class="els-input"
                    [ngModel]="current(row)"
                    (ngModelChange)="edits[row.definition.key] = $event"
                  >
                    @for (option of row.definition.options ?? []; track option) {
                      <option [value]="option">{{ option }}</option>
                    }
                  </select>
                }
                @default {
                  <input
                    [id]="'setting-' + row.definition.key"
                    [type]="row.definition.type === 'number' ? 'number' : 'text'"
                    class="els-input"
                    [ngModel]="current(row)"
                    (ngModelChange)="edits[row.definition.key] = $event"
                  />
                }
              }
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="els-btn-primary"
                  [disabled]="edits[row.definition.key] === undefined"
                  (click)="save(row)"
                >
                  {{ 'SETTINGS.SAVE' | translate }}
                </button>
                @if (row.value?.isSet) {
                  <span class="font-mono text-[var(--el-success)]" data-testid="setting-masked">
                    {{ row.value?.secret?.masked ?? '✓' }}
                  </span>
                  <button type="button" class="els-btn" (click)="clear(row)">
                    {{ 'SETTINGS.ADDITIONAL.CLEAR' | translate }}
                  </button>
                }
              </div>
            </div>
          }
        </div>
      </section>
    }
    @if (message(); as text) {
      <p class="text-xs text-[var(--el-danger)]" role="alert">{{ text }}</p>
    }

    <section
      class="mt-6 rounded-[var(--el-radius)] border border-[var(--el-danger)]/50 bg-[var(--el-bg-surface)] p-4 text-xs"
      data-testid="settings-project-reset-section"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-col gap-1">
          <h3 class="text-xs font-semibold text-[var(--el-danger)]">
            {{ 'SETTINGS.PROJECT_RESET_TITLE' | translate }}
          </h3>
          <p class="text-[11px] leading-relaxed text-[var(--el-text-muted)]">
            {{ 'SETTINGS.PROJECT_RESET_HINT' | translate }}
          </p>
        </div>
        <button
          type="button"
          class="rounded-[var(--el-radius)] border border-[var(--el-danger)] px-3 py-1.5 text-xs font-medium text-[var(--el-danger)] hover:bg-[var(--el-danger)] hover:text-white"
          data-testid="settings-reset-project"
          (click)="dialogs.confirmResetProject()"
        >
          {{ 'SETTINGS.PROJECT_RESET_BUTTON' | translate }}
        </button>
      </div>
    </section>
  `,
})
export class AdditionalTabComponent {
  private readonly api = inject(ApiService);
  private readonly i18n = inject(I18nService);
  readonly dialogs = inject(DialogsService);
  readonly rows = signal<Row[]>([]);
  readonly message = signal<string | null>(null);
  readonly lang = this.i18n.lang;
  edits: Record<string, unknown> = {};

  readonly groups = computed(() => {
    const map = new Map<string, Row[]>();
    for (const row of this.rows()) {
      map.set(row.definition.group, [...(map.get(row.definition.group) ?? []), row]);
    }
    return [...map].map(([name, rows]) => ({ name, rows }));
  });

  constructor() {
    void this.reload();
  }

  current(row: Row): unknown {
    return this.edits[row.definition.key] ?? row.value?.value ?? '';
  }

  async reload(): Promise<void> {
    const [definitions, values] = await Promise.all([
      this.api.listSettingDefinitions(),
      this.api.listSettingValues(),
    ]);
    const byKey = new Map(values.map((v) => [v.key, v]));
    this.rows.set(
      definitions.map((definition) => ({ definition, value: byKey.get(definition.key) })),
    );
  }

  async save(row: Row): Promise<void> {
    const key = row.definition.key;
    let value = this.edits[key];
    // Введённое значение (в т.ч. секрет) не держим в форме после отправки.
    this.edits = Object.fromEntries(Object.entries(this.edits).filter(([k]) => k !== key));
    if (row.definition.type === 'number') value = Number(value);
    if (row.definition.type === 'json' && typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        this.message.set('JSON');
        return;
      }
    }
    await this.put(key, value);
  }

  clear(row: Row): Promise<void> {
    return this.put(row.definition.key, null);
  }

  private async put(key: string, value: unknown): Promise<void> {
    this.message.set(null);
    try {
      await this.api.putSettingValue(key, value);
      await this.reload();
    } catch (error) {
      this.message.set(apiErrorMessage(error));
    }
  }
}
