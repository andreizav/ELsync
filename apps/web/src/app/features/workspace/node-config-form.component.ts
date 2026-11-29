import { JsonPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import type { GoogleAccountView, JsonSchema } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { FolderBrowserComponent } from '../agent-job/folder-browser.component';

export type ConfigFieldType = 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'json';

export interface ConfigField {
  key: string;
  type: ConfigFieldType;
  title: string;
  description: string | null;
  required: boolean;
  options: string[];
}

type DraftValue = string | boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Поля формы из верхнего уровня JSON Schema настроек узла (вложенное — JSON-полем). */
export function configFields(schema: JsonSchema | null | undefined): ConfigField[] {
  if (!schema || !isRecord(schema['properties'])) return [];
  const required = new Set(
    Array.isArray(schema['required'])
      ? schema['required'].filter((k): k is string => typeof k === 'string')
      : [],
  );
  return Object.entries(schema['properties']).map(([key, raw]) => {
    const prop = isRecord(raw) ? raw : {};
    const enumValues = Array.isArray(prop['enum'])
      ? prop['enum'].filter((v): v is string => typeof v === 'string')
      : [];
    const declared = prop['type'];
    let type: ConfigFieldType = 'json';
    if (enumValues.length > 0) type = 'enum';
    else if (declared === 'string') type = 'string';
    else if (declared === 'number') type = 'number';
    else if (declared === 'integer') type = 'integer';
    else if (declared === 'boolean') type = 'boolean';
    return {
      key,
      type,
      title: typeof prop['title'] === 'string' ? prop['title'] : key,
      description: typeof prop['description'] === 'string' ? prop['description'] : null,
      required: required.has(key),
      options: enumValues,
    };
  });
}

function toDraft(field: ConfigField, value: unknown): DraftValue {
  if (field.type === 'boolean') return value === true;
  if (value === undefined || value === null) return '';
  if (field.type === 'json') return JSON.stringify(value, null, 2);
  return String(value);
}

/** Собирает config из черновика формы; ключи вне схемы сохраняются как были. */
export function buildConfig(
  fields: ConfigField[],
  draft: Record<string, DraftValue>,
  original: unknown,
): { config: Record<string, unknown>; invalid: string[] } {
  const config: Record<string, unknown> = isRecord(original) ? { ...original } : {};
  const invalid: string[] = [];
  const cleared = new Set<string>();
  for (const field of fields) {
    const value = draft[field.key];
    if (field.type === 'boolean') {
      config[field.key] = value === true;
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') {
      cleared.add(field.key);
      if (field.required) invalid.push(field.key);
      continue;
    }
    if (field.type === 'number' || field.type === 'integer') {
      const num = Number(text);
      if (!Number.isFinite(num) || (field.type === 'integer' && !Number.isInteger(num))) {
        invalid.push(field.key);
        continue;
      }
      config[field.key] = num;
    } else if (field.type === 'json') {
      try {
        config[field.key] = JSON.parse(text) as unknown;
      } catch {
        invalid.push(field.key);
      }
    } else {
      config[field.key] = text;
    }
  }
  return {
    config: Object.fromEntries(Object.entries(config).filter(([key]) => !cleared.has(key))),
    invalid,
  };
}

/** Форма настроек узла из `configSchema` элемента (§14.2); редактируемая только у DRAFT-рутины. */
@Component({
  selector: 'els-node-config-form',
  imports: [JsonPipe, TranslatePipe, FolderBrowserComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (fields().length === 0) {
      <pre
        role="region"
        [attr.aria-label]="'CANVAS.INSPECTOR_CONFIG' | translate"
        tabindex="0"
        class="max-h-48 overflow-auto rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2 font-mono text-[11px] text-[var(--el-text)]"
      ><code>{{ config() | json }}</code></pre>
    } @else {
      <form class="flex flex-col gap-2" data-testid="node-config-form" (submit)="submit($event)">
        @for (field of fields(); track field.key) {
          <label class="flex flex-col gap-1">
            <span class="text-[var(--el-text-muted)]">
              {{ field.title }}
              @if (field.required) {
                <span aria-hidden="true"> *</span>
              }
            </span>
            @switch (field.type) {
              @case ('boolean') {
                <input
                  type="checkbox"
                  class="h-4 w-4 self-start"
                  [attr.data-testid]="'config-' + field.key"
                  [disabled]="!editable()"
                  [checked]="draft()[field.key] === true"
                  (change)="setValue(field.key, $any($event.target).checked)"
                />
              }
              @case ('enum') {
                <select
                  class="els-input"
                  [attr.data-testid]="'config-' + field.key"
                  [disabled]="!editable()"
                  [value]="draft()[field.key]"
                  (change)="setValue(field.key, $any($event.target).value)"
                >
                  @if (!field.required) {
                    <option value="">—</option>
                  }
                  @for (option of field.options; track option) {
                    <option [value]="option" [selected]="draft()[field.key] === option">
                      {{ option }}
                    </option>
                  }
                </select>
              }
              @case ('json') {
                <textarea
                  rows="3"
                  class="els-input font-mono text-[11px]"
                  [attr.data-testid]="'config-' + field.key"
                  [readOnly]="!editable()"
                  [value]="draft()[field.key]"
                  (input)="setValue(field.key, $any($event.target).value)"
                ></textarea>
              }
              @default {
                @if (editable() && field.key === 'accountId') {
                  @if (googleAccounts().length > 0) {
                    <select
                      class="els-input mb-1"
                      data-testid="account-id-select"
                      [value]="draft()[field.key]"
                      (change)="setValue(field.key, $any($event.target).value)"
                    >
                      <option value="">{{ 'CANVAS.SELECT_GOOGLE_ACCOUNT' | translate }}</option>
                      @for (acc of googleAccounts(); track acc.id) {
                        <option
                          [value]="'google:' + acc.accountEmail"
                          [selected]="draft()[field.key] === 'google:' + acc.accountEmail"
                        >
                          {{ acc.accountEmail }}
                        </option>
                      }
                    </select>
                  } @else {
                    <span class="text-[11px] text-[var(--el-text-muted)]">
                      {{ 'CANVAS.NO_GOOGLE_ACCOUNTS_HINT' | translate }}
                    </span>
                  }
                }
                <div class="flex gap-1">
                  <input
                    class="els-input min-w-0 flex-1"
                    [attr.data-testid]="'config-' + field.key"
                    [type]="field.type === 'string' ? 'text' : 'number'"
                    [readOnly]="!editable()"
                    [value]="draft()[field.key]"
                    (input)="setValue(field.key, $any($event.target).value)"
                  />
                  @if (editable() && field.key === 'path') {
                    <button
                      type="button"
                      class="els-btn shrink-0"
                      data-testid="toggle-folder-picker"
                      (click)="toggleFolderPicker(field.key)"
                    >
                      📁
                    </button>
                  }
                </div>
                @if (editable() && folderPickerFor() === field.key) {
                  <div class="mt-1">
                    <els-folder-browser (picked)="pickFolder(field.key, $event.path)" />
                  </div>
                }
              }
            }
            @if (field.description) {
              <span class="text-[11px] text-[var(--el-text-muted)]">{{ field.description }}</span>
            }
            @if (invalid().includes(field.key)) {
              <span class="text-[11px] text-[var(--el-danger)]" role="alert">
                {{ 'CANVAS.CONFIG_INVALID' | translate }}
              </span>
            }
          </label>
        }
        @if (editable()) {
          <button type="submit" class="els-btn-primary self-start" data-testid="node-config-save">
            {{ 'CANVAS.CONFIG_SAVE' | translate }}
          </button>
        } @else {
          <p class="text-[11px] text-[var(--el-text-muted)]">
            {{ 'CANVAS.CONFIG_READONLY_HINT' | translate }}
          </p>
        }
      </form>
    }
  `,
})
export class NodeConfigFormComponent {
  private readonly api = inject(ApiService, { optional: true });

  readonly schema = input<JsonSchema | null>(null);
  readonly config = input<unknown>({});
  readonly editable = input(false);
  readonly save = output<Record<string, unknown>>();

  readonly folderPickerFor = signal<string | null>(null);
  readonly googleAccounts = signal<GoogleAccountView[]>([]);
  private accountsLoaded = false;

  readonly fields = computed(() => configFields(this.schema()));
  readonly draft = linkedSignal<Record<string, DraftValue>>(() => {
    const current = this.config();
    const values = isRecord(current) ? current : {};
    return Object.fromEntries(this.fields().map((f) => [f.key, toDraft(f, values[f.key])]));
  });
  readonly invalid = linkedSignal<string[]>(() => {
    this.config();
    return [];
  });

  constructor() {
    effect(() => {
      if (
        !this.accountsLoaded &&
        this.editable() &&
        this.fields().some((f) => f.key === 'accountId') &&
        this.api
      ) {
        this.accountsLoaded = true;
        void this.api
          .listGoogleAccounts()
          .then((list) => this.googleAccounts.set(list))
          .catch(() => []);
      }
    });
  }

  toggleFolderPicker(key: string): void {
    this.folderPickerFor.update((cur) => (cur === key ? null : key));
  }

  pickFolder(key: string, pickedPath: string): void {
    this.setValue(key, pickedPath);
    this.folderPickerFor.set(null);
  }

  setValue(key: string, value: DraftValue): void {
    this.draft.update((d) => ({ ...d, [key]: value }));
  }

  submit(event: Event): void {
    event.preventDefault();
    if (!this.editable()) return;
    const { config, invalid } = buildConfig(this.fields(), this.draft(), this.config());
    this.invalid.set(invalid);
    if (invalid.length === 0) this.save.emit(config);
  }
}
