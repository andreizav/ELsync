import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import type {
  AgentGatesResult,
  AgentInstructionLogResponse,
  AgentInstructionView,
  PublishStage,
  RealtimeRoom,
  SubagentRun,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { apiErrorMessage } from '../../../core/api-error';
import { ApiService } from '../../../core/api.service';
import { RealtimeService } from '../../../core/realtime.service';
import { ShellStoreService } from '../../../core/shell-store.service';
import { SubagentChipsComponent } from '../../../shared/subagent-chips/subagent-chips.component';

/**
 * V3-19: карточка `ChatCard { type: 'agent_instruction' }` (spec §16.3–16.4):
 * статус DB-First инструкции, микро-плашки субагентов, компактный виджет гейтов,
 * просмотр хвоста дискового лога (`file://`, TTL 7–14 дней) и кнопка «Опубликовать в main».
 */
@Component({
  selector: 'els-agent-instruction-chat-card',
  imports: [RouterLink, TranslatePipe, SubagentChipsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs"
      data-testid="agent-instruction-card"
      [attr.data-status]="instruction()?.status ?? ''"
    >
      @if (loading()) {
        <p class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</p>
      } @else if (instruction(); as inst) {
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold text-[var(--el-text)]">
              {{ 'INSTRUCTION_CARD.TITLE' | translate }}
            </span>
            <span
              class="rounded border border-[var(--el-border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--el-text-muted)]"
              data-testid="instruction-orchestrator"
            >
              {{ inst.targetOrchestrator }}
            </span>
            @if (inst.gitBranch; as branch) {
              <span
                class="rounded border border-[var(--el-border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--el-accent)]"
                data-testid="instruction-branch"
              >
                {{ branch }}
              </span>
            }
            @if (inst.mergeCommit; as commit) {
              <span
                class="rounded border border-[var(--el-border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--el-text-muted)]"
                data-testid="instruction-merge-commit"
              >
                {{ commit.slice(0, 7) }}
              </span>
            }
          </div>
          <span
            class="rounded-full border px-2 py-0.5 text-[10px] font-medium"
            [class.border-[var(--el-success)]]="inst.status === 'PUBLISHED'"
            [class.text-[var(--el-success)]]="inst.status === 'PUBLISHED'"
            [class.border-[var(--el-demo)]]="
              inst.status === 'DEMO_READY' || inst.status === 'RUNNING'
            "
            [class.text-[var(--el-demo)]]="
              inst.status === 'DEMO_READY' || inst.status === 'RUNNING'
            "
            [class.border-[var(--el-danger)]]="inst.status === 'FAILED'"
            [class.text-[var(--el-danger)]]="inst.status === 'FAILED'"
            [class.border-[var(--el-border)]]="inst.status === 'QUEUED'"
            [class.text-[var(--el-text-muted)]]="inst.status === 'QUEUED'"
            data-testid="instruction-status"
          >
            {{ 'INSTRUCTION_CARD.STATUS.' + inst.status | translate }}
          </span>
        </div>

        <p class="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[var(--el-text-muted)]">
          {{ inst.promptText }}
        </p>

        @if (inst.resultSummary && inst.status !== 'FAILED') {
          <p
            class="mt-1.5 whitespace-pre-wrap text-[var(--el-text)]"
            data-testid="instruction-summary"
          >
            {{ inst.resultSummary }}
          </p>
        }
        @if (inst.error; as err) {
          <p class="mt-1.5 text-[var(--el-danger)]" role="alert" data-testid="instruction-error">
            {{ err }}
          </p>
        }

        @if (allRuns().length > 0) {
          <els-subagent-chips class="mt-2 block" [runs]="allRuns()" />
        }

        @if (gateRows().length > 0) {
          <ul
            class="mt-2 flex flex-wrap gap-2 rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 font-mono text-[11px]"
            data-testid="instruction-gates"
          >
            @for (gate of gateRows(); track gate.name) {
              <li
                [class.text-[var(--el-success)]]="gate.ok"
                [class.text-[var(--el-danger)]]="!gate.ok"
                [attr.data-gate]="gate.name"
                [attr.data-ok]="gate.ok"
              >
                {{ gate.ok ? '✓' : '✗' }} {{ 'JOB.GATE.' + gate.name | translate }}
              </li>
            }
          </ul>
        }

        @if (publishStages().length > 0) {
          <ol class="mt-2 flex flex-wrap gap-2 font-mono text-[10px] text-[var(--el-text-muted)]">
            @for (st of publishStages(); track st.stage) {
              <li [class.text-[var(--el-success)]]="st.ok" [class.text-[var(--el-danger)]]="!st.ok">
                {{ st.ok ? '✓' : '✗' }} {{ 'JOB.STAGE.' + st.stage | translate }}
              </li>
            }
          </ol>
        }

        <div class="mt-2.5 flex flex-wrap items-center gap-2">
          @if (inst.agentJobId && inst.status === 'DEMO_READY') {
            <button
              type="button"
              class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs text-[var(--el-text)] hover:border-[var(--el-accent)] disabled:opacity-50"
              data-testid="instruction-edit-toggle"
              [disabled]="busy() !== null"
              (click)="toggleEdit()"
            >
              {{
                (editOpen() ? 'INSTRUCTION_CARD.EDIT_HIDE' : 'INSTRUCTION_CARD.EDIT') | translate
              }}
            </button>
            <button
              type="button"
              class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs text-[var(--el-text)] hover:border-[var(--el-accent)] disabled:opacity-50"
              data-testid="instruction-run-gates"
              [disabled]="busy() !== null"
              (click)="runGates()"
            >
              {{
                (busy() === 'gates'
                  ? 'INSTRUCTION_CARD.GATES_RUNNING'
                  : 'INSTRUCTION_CARD.RUN_GATES'
                ) | translate
              }}
            </button>
            <button
              type="button"
              class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 text-xs font-medium text-white hover:brightness-110 disabled:opacity-50"
              data-testid="instruction-publish-main"
              [disabled]="busy() !== null || gatesBlocking()"
              (click)="publishToMain()"
            >
              {{
                (busy() === 'publish'
                  ? 'INSTRUCTION_CARD.PUBLISHING'
                  : 'INSTRUCTION_CARD.PUBLISH_MAIN'
                ) | translate
              }}
            </button>
            <button
              type="button"
              class="rounded-[var(--el-radius)] border bg-[var(--el-bg-canvas)] px-2 py-1 text-xs disabled:opacity-50"
              [class.border-[var(--el-danger)]]="confirmDiscard()"
              [class.text-[var(--el-danger)]]="confirmDiscard()"
              [class.border-[var(--el-border)]]="!confirmDiscard()"
              [class.text-[var(--el-text-muted)]]="!confirmDiscard()"
              data-testid="instruction-discard"
              [disabled]="busy() !== null"
              (click)="discard()"
            >
              {{
                (confirmDiscard() ? 'INSTRUCTION_CARD.DISCARD_CONFIRM' : 'INSTRUCTION_CARD.DISCARD')
                  | translate
              }}
            </button>
          }

          @if (inst.status === 'PUBLISHED') {
            @if (inst.revertCommit; as rev) {
              <span
                class="rounded border border-[var(--el-danger)]/50 px-2 py-0.5 text-[11px] text-[var(--el-danger)]"
                data-testid="instruction-reverted"
              >
                {{ 'INSTRUCTION_CARD.REVERTED' | translate }} · {{ rev.slice(0, 7) }}
              </span>
            } @else if (inst.publicationId) {
              <button
                type="button"
                class="rounded-[var(--el-radius)] border bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs disabled:opacity-50"
                [class.border-[var(--el-danger)]]="confirmRevert()"
                [class.text-[var(--el-danger)]]="confirmRevert()"
                [class.border-[var(--el-border)]]="!confirmRevert()"
                [class.text-[var(--el-text)]]="!confirmRevert()"
                data-testid="instruction-revert"
                [disabled]="busy() !== null"
                (click)="revertPublished()"
              >
                {{
                  (busy() === 'revert'
                    ? 'INSTRUCTION_CARD.REVERTING'
                    : confirmRevert()
                      ? 'INSTRUCTION_CARD.REVERT_CONFIRM'
                      : 'INSTRUCTION_CARD.REVERT'
                  ) | translate
                }}
              </button>
            }
          }

          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text-muted)] hover:border-[var(--el-accent)] hover:text-[var(--el-text)]"
            data-testid="instruction-toggle-log"
            (click)="toggleLog()"
          >
            {{
              (logOpen() ? 'INSTRUCTION_CARD.HIDE_LOG' : 'INSTRUCTION_CARD.SHOW_LOG') | translate
            }}
          </button>

          @if (inst.previewUrl; as previewUrl) {
            <a
              [href]="previewUrl"
              target="_blank"
              rel="noopener"
              class="text-xs text-[var(--el-accent)] hover:underline"
            >
              {{ 'INSTRUCTION_CARD.OPEN_PREVIEW' | translate }}
            </a>
          }
          @if (inst.agentJobId; as jobId) {
            <a
              [routerLink]="['/jobs', jobId]"
              class="ml-auto text-xs text-[var(--el-accent)] hover:underline"
              data-testid="instruction-open-job"
            >
              {{ 'INSTRUCTION_CARD.OPEN_JOB' | translate }}
            </a>
          }
        </div>

        @if (editOpen() && inst.status === 'DEMO_READY') {
          <div class="mt-2 flex flex-col gap-1.5" data-testid="instruction-edit-box">
            <textarea
              rows="2"
              data-testid="instruction-edit-input"
              class="w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--el-text)] outline-none focus:border-[var(--el-accent)]"
              [placeholder]="'INSTRUCTION_CARD.EDIT_PLACEHOLDER' | translate"
              [value]="editDraft()"
              (input)="onEditInput($event)"
            ></textarea>
            <div class="flex justify-end">
              <button
                type="button"
                data-testid="instruction-edit-send"
                class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 text-xs font-medium text-white hover:brightness-110 disabled:opacity-50"
                [disabled]="busy() !== null || !editDraft().trim()"
                (click)="sendEdit()"
              >
                {{
                  (busy() === 'edit'
                    ? 'INSTRUCTION_CARD.EDIT_SENDING'
                    : 'INSTRUCTION_CARD.EDIT_SEND'
                  ) | translate
                }}
              </button>
            </div>
          </div>
        }

        @if (logOpen()) {
          <div
            class="mt-2 rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2 font-mono text-[10px]"
            data-testid="instruction-log-box"
          >
            @if (logLoading()) {
              <p class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</p>
            } @else if (logData(); as log) {
              @if (!log.available) {
                <p class="text-[var(--el-text-muted)]" data-testid="instruction-log-rotated">
                  {{ 'INSTRUCTION_CARD.LOG_ROTATED' | translate }}
                </p>
              } @else {
                @if (log.truncated) {
                  <p class="mb-1 text-[var(--el-demo)]">
                    {{
                      'INSTRUCTION_CARD.LOG_TRUNCATED'
                        | translate: { kb: Math.round(log.sizeBytes / 1024) }
                    }}
                  </p>
                }
                <pre class="max-h-40 overflow-auto whitespace-pre-wrap text-[var(--el-text)]">{{
                  log.text
                }}</pre>
              }
            }
          </div>
        }

        @if (actionError(); as errMsg) {
          <p class="mt-2 text-[var(--el-danger)]" role="alert">{{ errMsg }}</p>
        }
      } @else {
        <p class="text-[var(--el-text-muted)]">{{ 'INSTRUCTION_CARD.NOT_FOUND' | translate }}</p>
      }
    </div>
  `,
})
export class AgentInstructionChatCardComponent {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Math = Math;

  readonly instructionId = input.required<string>();
  readonly initial = input<AgentInstructionView | null>(null);
  readonly initialGates = input<AgentGatesResult | null>(null);

  readonly instruction = signal<AgentInstructionView | null>(null);
  readonly loading = signal(true);
  readonly gates = signal<AgentGatesResult | null>(null);
  readonly liveRuns = signal<SubagentRun[]>([]);
  readonly publishStages = signal<Array<{ stage: PublishStage; ok: boolean }>>([]);
  readonly busy = signal<'gates' | 'publish' | 'discard' | 'edit' | 'revert' | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly editOpen = signal(false);
  readonly editDraft = signal('');
  readonly confirmDiscard = signal(false);
  readonly confirmRevert = signal(false);
  readonly logOpen = signal(false);
  readonly logLoading = signal(false);
  readonly logData = signal<AgentInstructionLogResponse | null>(null);

  readonly allRuns = computed(() => {
    const stored = this.instruction()?.subagentRuns ?? [];
    if (stored.length > 0) return stored;
    return this.liveRuns();
  });

  readonly gateRows = computed(() => {
    const g = this.gates();
    if (!g) return [];
    return [
      { name: 'build', ok: g.build.ok },
      { name: 'typecheck', ok: g.typecheck.ok },
      { name: 'test', ok: g.test.ok },
      { name: 'allowlist', ok: g.allowlist.ok },
    ];
  });

  /** Если гейты уже прогонялись и среди них есть красный — блокируем публикацию до исправления. */
  readonly gatesBlocking = computed(() => {
    const g = this.gates();
    if (!g) return false;
    return !(g.build.ok && g.typecheck.ok && g.test.ok && g.allowlist.ok);
  });

  constructor() {
    effect(() => {
      const presetGates = this.initialGates();
      if (presetGates) this.gates.set(presetGates);
    });

    effect(() => {
      const id = this.instructionId();
      const preset = this.initial();
      if (preset && preset.id === id) {
        this.instruction.set(preset);
        this.loading.set(false);
        return;
      }
      void this.load(id);
    });

    effect((onCleanup) => {
      const jobId = this.instruction()?.agentJobId;
      if (!jobId) return;
      const release = this.realtime.joinRoom(`job:${jobId}` as RealtimeRoom);
      onCleanup(() => release());
    });

    this.realtime
      .on('agent.instruction.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((updated) => {
        if (updated.id === this.instructionId()) {
          this.instruction.set(updated);
          if (updated.subagentRuns.length > 0) this.liveRuns.set([]);
        }
      });

    this.realtime
      .on('subagent.run')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((run) => {
        const inst = this.instruction();
        if (!inst) return;
        if (
          run.agentInstructionId === inst.id ||
          (inst.agentJobId && run.agentJobId === inst.agentJobId)
        ) {
          this.liveRuns.update((prev) => [...prev, run]);
        }
      });

    this.realtime
      .on('agent.gates.result')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (result.jobId === this.instruction()?.agentJobId) {
          this.gates.set(result);
        }
      });

    this.realtime
      .on('agent.publish.progress')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.jobId !== this.instruction()?.agentJobId) return;
        this.publishStages.update((prev) => [
          ...prev.filter((p) => p.stage !== ev.stage),
          { stage: ev.stage, ok: ev.ok },
        ]);
      });
  }

  async runGates(): Promise<boolean> {
    const jobId = this.instruction()?.agentJobId;
    if (!jobId || this.busy() !== null) return false;
    this.busy.set('gates');
    this.actionError.set(null);
    try {
      const res = await this.api.runGates(jobId);
      this.gates.set(res);
      return res.build.ok && res.typecheck.ok && res.test.ok && res.allowlist.ok;
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  async publishToMain(): Promise<void> {
    const inst = this.instruction();
    const jobId = inst?.agentJobId;
    if (!inst || !jobId || this.busy() !== null) return;
    this.actionError.set(null);

    if (!this.gates()) {
      const passed = await this.runGates();
      if (!passed) return;
    } else if (this.gatesBlocking()) {
      return;
    }

    this.busy.set('publish');
    this.confirmDiscard.set(false);
    try {
      const res = await this.api.publishJob(jobId);
      const refreshed = await this.api.getAgentInstruction(inst.id).catch(() => null);
      this.instruction.update((cur) =>
        cur
          ? {
              ...cur,
              ...(refreshed?.status === 'PUBLISHED' ? refreshed : {}),
              status: 'PUBLISHED',
              jobStatus: 'PUBLISHED',
              mergeCommit: refreshed?.mergeCommit ?? res.mergeCommit,
              publicationId: refreshed?.publicationId ?? cur.publicationId ?? null,
            }
          : cur,
      );
      this.store.notify(this.translate.instant('INSTRUCTION_CARD.PUBLISHED_TOAST'), 'info');
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.busy.set(null);
    }
  }

  toggleEdit(): void {
    this.editOpen.update((v) => !v);
    this.confirmDiscard.set(false);
  }

  onEditInput(event: Event): void {
    this.editDraft.set((event.target as HTMLTextAreaElement | null)?.value ?? '');
  }

  async sendEdit(): Promise<void> {
    const jobId = this.instruction()?.agentJobId;
    const text = this.editDraft().trim();
    if (!jobId || !text || this.busy() !== null) return;
    this.busy.set('edit');
    this.actionError.set(null);
    try {
      await this.api.postAgentMessage(jobId, { text, inputMode: 'text' });
      this.editDraft.set('');
      this.editOpen.set(false);
      this.gates.set(null);
      this.instruction.update((cur) =>
        cur ? { ...cur, status: 'RUNNING', jobStatus: 'RUNNING' } : cur,
      );
      this.store.notify(this.translate.instant('INSTRUCTION_CARD.EDIT_SENT_TOAST'), 'info');
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.busy.set(null);
    }
  }

  async discard(): Promise<void> {
    const jobId = this.instruction()?.agentJobId;
    if (!jobId || this.busy() !== null) return;
    if (!this.confirmDiscard()) {
      this.confirmDiscard.set(true);
      return;
    }
    this.confirmDiscard.set(false);
    this.busy.set('discard');
    this.actionError.set(null);
    try {
      await this.api.discardJob(jobId);
      this.instruction.update((cur) =>
        cur ? { ...cur, status: 'FAILED', jobStatus: 'DISCARDED' } : cur,
      );
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.busy.set(null);
    }
  }

  async revertPublished(): Promise<void> {
    const pubId = this.instruction()?.publicationId;
    if (!pubId || this.busy() !== null) return;
    if (!this.confirmRevert()) {
      this.confirmRevert.set(true);
      return;
    }
    this.confirmRevert.set(false);
    this.busy.set('revert');
    this.actionError.set(null);
    try {
      const res = await this.api.revertPublication(pubId);
      this.instruction.update((cur) => (cur ? { ...cur, revertCommit: res.revertCommit } : cur));
      this.store.notify(this.translate.instant('INSTRUCTION_CARD.REVERTED_TOAST'), 'info');
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.busy.set(null);
    }
  }

  async toggleLog(): Promise<void> {
    const next = !this.logOpen();
    this.logOpen.set(next);
    if (!next) return;
    this.logLoading.set(true);
    try {
      this.logData.set(await this.api.getAgentInstructionLog(this.instructionId()));
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.logLoading.set(false);
    }
  }

  private async load(id: string): Promise<void> {
    this.loading.set(true);
    try {
      this.instruction.set(await this.api.getAgentInstruction(id));
    } catch {
      this.instruction.set(null);
    } finally {
      this.loading.set(false);
    }
  }
}
