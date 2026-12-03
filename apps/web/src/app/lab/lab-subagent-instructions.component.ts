import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { AgentInstructionView } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { apiErrorMessage } from '../core/api-error';
import { ApiService } from '../core/api.service';
import { AgentInstructionChatCardComponent } from '../features/command-chat/cards/agent-instruction-chat-card.component';
import { SubagentChipsComponent } from '../shared/subagent-chips/subagent-chips.component';
import { MOCK_INSTRUCTION_GATES, MOCK_SUBAGENT_SHOWCASE } from '../testing/mock-fixtures';

/**
 * `/lab` V3-19: витрина плашек субагентов (OCR, STT, RAG с эскалацией Tier 1 → Tier 2, QuickJS, Tier 3)
 * и карточек `agent_instruction` с гейтами, дисковым логом и публикацией в `main`.
 */
@Component({
  selector: 'els-lab-subagent-instructions',
  imports: [TranslatePipe, SubagentChipsComponent, AgentInstructionChatCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-3 text-xs" data-testid="lab-subagent-instructions">
      @if (loading()) {
        <p class="text-[var(--el-text-muted)]" data-testid="lab-instructions-loading">
          {{ 'COMMON.LOADING' | translate }}
        </p>
      } @else if (error(); as err) {
        <p class="text-[var(--el-danger)]" role="alert" data-testid="lab-instructions-error">
          {{ err }}
        </p>
      } @else if (instructions().length === 0) {
        <p class="text-[var(--el-text-muted)]" data-testid="lab-instructions-empty">
          {{ 'INSTRUCTION_CARD.EMPTY' | translate }}
        </p>
      } @else {
        <div
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2.5"
        >
          <div class="mb-1.5 text-[11px] font-semibold text-[var(--el-text-muted)]">
            {{ 'INSTRUCTION_CARD.SUBAGENTS_LABEL' | translate }}
          </div>
          <els-subagent-chips [runs]="showcaseRuns" />
        </div>
        <div class="grid gap-3 md:grid-cols-2">
          @for (item of instructions(); track item.id; let first = $first) {
            <els-agent-instruction-chat-card
              [instructionId]="item.id"
              [initial]="item"
              [initialGates]="first ? demoGates : null"
            />
          }
        </div>
      }
    </div>
  `,
})
export class LabSubagentInstructionsComponent {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  readonly showcaseRuns = MOCK_SUBAGENT_SHOWCASE;
  readonly demoGates = MOCK_INSTRUCTION_GATES;
  readonly instructions = signal<AgentInstructionView[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.instructions.set(await this.api.listAgentInstructions());
    } catch (err) {
      this.error.set(apiErrorMessage(err, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.loading.set(false);
    }
  }
}
