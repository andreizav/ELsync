import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import type { INodeExecutionData, SandboxEvalItem, SandboxEvalResponse } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { apiErrorMessage } from '../../core/api-error';
import { ApiService } from '../../core/api.service';
import { ExecutionDataViewerComponent } from '../../shared/execution-data-viewer/execution-data-viewer.component';

const DEFAULT_CODE = `return items.map((item) => ({\n  json: {\n    ...item.json,\n    processedAt: date.format(new Date()),\n  },\n}));`;
const DEFAULT_INPUT = JSON.stringify([{ file: 'photo.jpg', sizeKb: 840 }], null, 2);

/**
 * Инспектор `code.quickjs.action` (V3-16, spec §6):
 * редактор кода + «▶ Проверить на последнем входе» с результатом (`ExecutionDataViewer`),
 * логами `console.log`, ошибкой (`SANDBOX_*` + строка) и длительностью.
 */
@Component({
  selector: 'els-quickjs-inspector',
  imports: [TranslatePipe, ExecutionDataViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex flex-col gap-2 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2.5 text-xs"
      data-testid="quickjs-inspector"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold text-[var(--el-text)]">
          {{ 'QUICKJS.TITLE' | translate }}
        </span>
        @if (result(); as res) {
          <span
            class="rounded border px-1.5 py-0.5 font-mono text-[10px]"
            [class]="
              res.ok
                ? 'border-[var(--el-success)] text-[var(--el-success)]'
                : 'border-[var(--el-danger)] text-[var(--el-danger)]'
            "
            data-testid="quickjs-duration"
          >
            {{ 'QUICKJS.DURATION' | translate: { ms: res.durationMs } }}
          </span>
        }
      </div>

      <label class="flex flex-col gap-1">
        <span class="text-[11px] text-[var(--el-text-muted)]">{{
          'QUICKJS.CODE_LABEL' | translate
        }}</span>
        <textarea
          rows="5"
          spellcheck="false"
          data-testid="quickjs-code-editor"
          class="w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2 font-mono text-[11px] text-[var(--el-text)]"
          [value]="code()"
          (input)="code.set(readValue($event))"
        ></textarea>
      </label>

      <label class="flex flex-col gap-1">
        <span class="text-[11px] text-[var(--el-text-muted)]">{{
          'QUICKJS.INPUT_LABEL' | translate
        }}</span>
        <textarea
          rows="3"
          spellcheck="false"
          data-testid="quickjs-sample-input"
          class="w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2 font-mono text-[11px] text-[var(--el-text)]"
          [value]="sampleInput()"
          (input)="sampleInput.set(readValue($event))"
        ></textarea>
      </label>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-[11px] text-[var(--el-text-muted)]">
          {{ 'QUICKJS.LIMITS_HINT' | translate }}
        </span>
        <button
          type="button"
          class="els-btn-primary"
          data-testid="quickjs-eval-btn"
          [disabled]="running() || !code().trim()"
          (click)="runEval()"
        >
          ▶ {{ (running() ? 'QUICKJS.RUNNING' : 'QUICKJS.RUN_CHECK') | translate }}
        </button>
      </div>

      @if (inputError(); as msg) {
        <p class="text-[var(--el-danger)]" role="alert" data-testid="quickjs-input-error">
          {{ msg }}
        </p>
      }

      @if (result(); as res) {
        @if (!res.ok && res.error; as err) {
          <div
            class="rounded border border-[var(--el-danger)] bg-[rgba(248,81,73,0.12)] p-2 text-[11px]"
            role="alert"
            data-testid="quickjs-error"
          >
            <div class="font-mono font-semibold text-[var(--el-danger)]">
              {{ err.code }}
              @if (err.line) {
                <span> · {{ 'QUICKJS.LINE' | translate: { line: err.line } }}</span>
              }
            </div>
            <p class="mt-0.5 text-[var(--el-text)]">{{ err.message }}</p>
          </div>
        }

        @if (res.logs.length > 0) {
          <div
            class="rounded border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2 font-mono text-[11px]"
            data-testid="quickjs-logs"
          >
            <div class="mb-1 text-[10px] text-[var(--el-text-muted)]">
              {{ 'QUICKJS.LOGS' | translate }}
            </div>
            @for (line of res.logs; track $index) {
              <div class="text-[var(--el-text)]">{{ line }}</div>
            }
          </div>
        }

        @if (res.ok) {
          <div data-testid="quickjs-output">
            <els-execution-data-viewer [items]="resultExecutionItems()" />
          </div>
        }
      }
    </div>
  `,
})
export class QuickJsInspectorComponent {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  readonly initialCode = input<string | null>(null);
  readonly initialInput = input<SandboxEvalItem[] | null>(null);
  readonly staticResult = input<SandboxEvalResponse | null>(null);

  readonly code = signal(DEFAULT_CODE);
  readonly sampleInput = signal(DEFAULT_INPUT);
  readonly running = signal(false);
  readonly inputError = signal<string | null>(null);
  readonly evalResult = signal<SandboxEvalResponse | null>(null);

  readonly result = computed(() => this.evalResult() ?? this.staticResult());

  readonly resultExecutionItems = computed<INodeExecutionData[]>(() => {
    const res = this.result();
    if (!res?.ok) return [];
    const items = res.items ?? res.ports?.[0] ?? [];
    return items.map((entry) => ({ json: entry.json }));
  });

  constructor() {
    effect(() => {
      const code = this.initialCode();
      const items = this.initialInput();
      untracked(() => {
        if (code && code.trim().length > 0) this.code.set(code);
        if (items && items.length > 0) {
          this.sampleInput.set(
            JSON.stringify(
              items.map((i) => i.json),
              null,
              2,
            ),
          );
        }
      });
    });
  }

  readValue(event: Event): string {
    return (event.target as HTMLTextAreaElement | null)?.value ?? '';
  }

  async runEval(): Promise<void> {
    if (this.running()) return;
    this.inputError.set(null);

    let items: SandboxEvalItem[];
    try {
      const parsed = JSON.parse(this.sampleInput() || '[]') as unknown;
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      items = arr.map((entry) => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
          throw new Error(this.translate.instant('QUICKJS.INPUT_INVALID'));
        }
        const record = entry as Record<string, unknown>;
        const maybeJson = record['json'];
        if (
          Object.keys(record).length === 1 &&
          typeof maybeJson === 'object' &&
          maybeJson !== null &&
          !Array.isArray(maybeJson)
        ) {
          return { json: maybeJson as Record<string, unknown> };
        }
        return { json: record };
      });
    } catch (err) {
      this.inputError.set(apiErrorMessage(err, this.translate.instant('QUICKJS.INPUT_INVALID')));
      return;
    }

    this.running.set(true);
    try {
      const res = await this.api.evalSandbox({ code: this.code(), items });
      this.evalResult.set(res);
    } catch (err) {
      this.inputError.set(apiErrorMessage(err, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.running.set(false);
    }
  }
}
