import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RealtimeService } from '../../../core/realtime.service';
import {
  MOCK_AGENT_INSTRUCTIONS,
  MOCK_INSTRUCTION_DEMO_ID,
  MOCK_INSTRUCTION_GATES,
  MOCK_INSTRUCTION_LOG,
} from '../../../testing/mock-fixtures';
import { FakeSocket, provideWebTest } from '../../../testing/test-providers';
import { AgentInstructionChatCardComponent } from './agent-instruction-chat-card.component';

const DEMO_INSTRUCTION = MOCK_AGENT_INSTRUCTIONS[0];
if (!DEMO_INSTRUCTION) throw new Error('MOCK_AGENT_INSTRUCTIONS is empty');

describe('V3-19: карточка agent_instruction и плашки субагентов', () => {
  it('рендерит плашки Tier 1 $0 / Tier 2, прогоняет гейты, открывает лог и публикует в main', async () => {
    const socket = new FakeSocket();
    const publishedJobs: string[] = [];
    let gatesCalls = 0;

    await TestBed.configureTestingModule({
      imports: [AgentInstructionChatCardComponent],
      providers: [
        provideRouter([]),
        ...provideWebTest({
          socket,
          api: {
            getAgentInstruction: () => Promise.resolve(DEMO_INSTRUCTION),
            getAgentInstructionLog: () => Promise.resolve(MOCK_INSTRUCTION_LOG),
            runGates: () => {
              gatesCalls += 1;
              return Promise.resolve(MOCK_INSTRUCTION_GATES);
            },
            publishJob: (jobId: string) => {
              publishedJobs.push(jobId);
              return Promise.resolve({
                jobId,
                status: 'PUBLISHED',
                mergeCommit: 'abc1234',
              });
            },
          },
        }),
      ],
    }).compileComponents();

    TestBed.inject(RealtimeService).connect();
    const fixture = TestBed.createComponent(AgentInstructionChatCardComponent);
    fixture.componentRef.setInput('instructionId', MOCK_INSTRUCTION_DEMO_ID);
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const chips = root.querySelectorAll('[data-testid="subagent-chip"]');
    expect(chips.length).toBeGreaterThanOrEqual(4);
    expect(root.textContent).toContain('OCR');
    expect(root.textContent).toContain('STT');
    expect(root.textContent).toContain('RAG');
    expect(root.textContent).toContain('QuickJS');
    expect(root.textContent).toContain('$0');

    const logBtn = root.querySelector<HTMLButtonElement>('[data-testid="instruction-toggle-log"]');
    logBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="instruction-log-box"]')?.textContent).toContain(
      'delegate(rag_search)',
    );

    const publishBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="instruction-publish-main"]',
    );
    expect(publishBtn).not.toBeNull();
    publishBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(gatesCalls).toBe(1);
    expect(publishedJobs).toEqual([DEMO_INSTRUCTION.agentJobId]);
    expect(
      root.querySelector('[data-testid="agent-instruction-card"]')?.getAttribute('data-status'),
    ).toBe('PUBLISHED');
  });
});
