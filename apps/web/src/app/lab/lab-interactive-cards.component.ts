import { ChangeDetectionStrategy, Component } from '@angular/core';
import { AgentJobSession } from '../features/agent-job/agent-job.session';
import { AgentInstructionChatCardComponent } from '../features/command-chat/cards/agent-instruction-chat-card.component';
import { AlertChatCardComponent } from '../features/command-chat/cards/alert-chat-card.component';
import { InputRequestChatCardComponent } from '../features/command-chat/cards/input-request-chat-card.component';
import { RunChatCardComponent } from '../features/command-chat/cards/run-chat-card.component';
import { WorkflowChatCardComponent } from '../features/command-chat/cards/workflow-chat-card.component';
import { RUN_ID, WORKFLOW_ID } from '../testing/fixtures';
import {
  MOCK_ALERTS,
  MOCK_INPUT_KINDS,
  MOCK_INSTRUCTION_DEMO_ID,
  MOCK_INSTRUCTION_GATES,
} from '../testing/mock-fixtures';

/**
 * `/lab` V3-11 + V3-19: все виды карточек ленты пульта. Сессии задачи нет (как в ленте) —
 * `UserInputCard` и `AgentInstructionChatCard` работают напрямую через API.
 */
@Component({
  selector: 'els-lab-interactive-cards',
  imports: [
    AlertChatCardComponent,
    RunChatCardComponent,
    WorkflowChatCardComponent,
    InputRequestChatCardComponent,
    AgentInstructionChatCardComponent,
  ],
  providers: [{ provide: AgentJobSession, useValue: null }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="grid gap-3 md:grid-cols-2" data-testid="lab-chat-interactive-cards">
      <els-agent-instruction-chat-card
        [instructionId]="instructionId"
        [initialGates]="instructionGates"
      />
      <els-alert-chat-card [alertId]="alertId" />
      <els-run-chat-card [workflowRunId]="runId" />
      <els-workflow-chat-card [workflowId]="workflowId" />
      @for (req of inputs; track req.id) {
        <els-input-request-chat-card [requestId]="req.id" [initial]="req" />
      }
    </div>
  `,
})
export class LabInteractiveCardsComponent {
  readonly alertId = MOCK_ALERTS[0]?.id ?? '';
  readonly runId = RUN_ID;
  readonly workflowId = WORKFLOW_ID;
  readonly inputs = MOCK_INPUT_KINDS;
  readonly instructionId = MOCK_INSTRUCTION_DEMO_ID;
  readonly instructionGates = MOCK_INSTRUCTION_GATES;
}
