import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { DelegationTier } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';

export interface SubagentChipItem {
  tool: string;
  tier: DelegationTier;
  status: 'ok' | 'error' | 'escalated';
  durationMs: number;
  costUsd?: number | null | undefined;
  modelId?: string | undefined;
  error?: string | undefined;
}

const TOOL_LABELS: Readonly<Record<string, string>> = {
  ocr: 'OCR',
  stt: 'STT',
  rag: 'RAG',
  rag_search: 'RAG',
  search_memory: 'RAG',
  search_experience: 'RAG',
  quickjs: 'QuickJS',
  quickjs_eval: 'QuickJS',
  summarize: 'Summary',
};

/**
 * V3-19: микро-плашки субагентов («инструмент · Tier N · $0 / $X.XX», spec §16.4).
 * Отображаются у ответов пульта (`ChatMessage.toolCalls`) и в карточке `agent_instruction`.
 */
@Component({
  selector: 'els-subagent-chips',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (runs().length > 0) {
      <ul
        class="flex flex-wrap items-center gap-1.5"
        role="list"
        [attr.aria-label]="'INSTRUCTION_CARD.SUBAGENTS_LABEL' | translate"
        data-testid="subagent-chips"
      >
        @for (run of runs(); track $index) {
          <li
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px]"
            [class.border-[var(--el-border)]]="run.status === 'ok'"
            [class.bg-[var(--el-bg-surface)]]="run.status === 'ok'"
            [class.text-[var(--el-text)]]="run.status === 'ok'"
            [class.border-[var(--el-demo)]]="run.status === 'escalated'"
            [class.text-[var(--el-demo)]]="run.status === 'escalated'"
            [class.border-[var(--el-danger)]]="run.status === 'error'"
            [class.text-[var(--el-danger)]]="run.status === 'error'"
            [title]="chipTitle(run)"
            [attr.data-tier]="run.tier"
            [attr.data-status]="run.status"
            [attr.data-tool]="run.tool"
            data-testid="subagent-chip"
          >
            <span aria-hidden="true">{{ statusIcon(run.status) }}</span>
            <span class="font-semibold">{{ toolLabel(run.tool) }}</span>
            <span class="text-[var(--el-text-muted)]">·</span>
            <span>{{ 'INSTRUCTION_CARD.TIER' | translate: { tier: run.tier } }}</span>
            @if (formatCost(run); as cost) {
              <span class="text-[var(--el-text-muted)]">·</span>
              <span [class.text-[var(--el-success)]]="cost === '$0'">{{ cost }}</span>
            }
          </li>
        }
      </ul>
    }
  `,
})
export class SubagentChipsComponent {
  readonly runs = input<readonly SubagentChipItem[]>([]);

  toolLabel(tool: string): string {
    return TOOL_LABELS[tool.toLowerCase()] ?? tool;
  }

  statusIcon(status: SubagentChipItem['status']): string {
    if (status === 'escalated') return '↗';
    if (status === 'error') return '✗';
    return '●';
  }

  formatCost(run: SubagentChipItem): string | null {
    if (run.costUsd === 0 || (run.costUsd === undefined && run.tier === 1)) {
      return '$0';
    }
    if (run.costUsd === null || run.costUsd === undefined) return null;
    return run.costUsd < 0.01 ? `$${run.costUsd.toFixed(4)}` : `$${run.costUsd.toFixed(2)}`;
  }

  chipTitle(run: SubagentChipItem): string {
    const parts = [`${this.toolLabel(run.tool)} · Tier ${run.tier}`, `${run.durationMs} ms`];
    if (run.modelId) parts.push(run.modelId);
    if (run.error) parts.push(run.error);
    return parts.join(' — ');
  }
}
