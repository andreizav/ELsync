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

  it('позволяет внести правки в активное дерево до публикации и откатить изменения после публикации', async () => {
    const socket = new FakeSocket();
    const sentEdits: Array<{ jobId: string; text: string }> = [];
    const revertedPubs: string[] = [];
    const pubId = '01937a5e-00fa-7000-8000-0000000000fa';
    let published = false;

    await TestBed.configureTestingModule({
      imports: [AgentInstructionChatCardComponent],
      providers: [
        provideRouter([]),
        ...provideWebTest({
          socket,
          api: {
            getAgentInstruction: () =>
              Promise.resolve(
                published
                  ? {
                      ...DEMO_INSTRUCTION,
                      status: 'PUBLISHED',
                      jobStatus: 'PUBLISHED',
                      publicationId: pubId,
                      mergeCommit: 'abc1234',
                      revertCommit: null,
                    }
                  : DEMO_INSTRUCTION,
              ),
            postAgentMessage: (jobId: string, body: { text: string }) => {
              sentEdits.push({ jobId, text: body.text });
              return Promise.resolve({
                id: '01937a5e-00fb-7000-8000-0000000000fb',
                jobId,
                role: 'user',
                kind: 'text',
                content: { text: body.text },
                createdAt: DEMO_INSTRUCTION.createdAt,
              });
            },
            runGates: () => Promise.resolve(MOCK_INSTRUCTION_GATES),
            publishJob: (jobId: string) => {
              published = true;
              return Promise.resolve({ jobId, status: 'PUBLISHED', mergeCommit: 'abc1234' });
            },
            revertPublication: (id: string) => {
              revertedPubs.push(id);
              return Promise.resolve({
                publication: {
                  id,
                  jobId: DEMO_INSTRUCTION.agentJobId,
                  kind: 'CHAT',
                  jobKind: 'CHAT_WORK',
                  branch: 'feat/chat-work',
                  title: 'Test',
                  mergeCommit: 'abc1234',
                  publishedAt: DEMO_INSTRUCTION.createdAt,
                  revertCommit: 'def5678',
                  revertedAt: DEMO_INSTRUCTION.createdAt,
                },
                revertCommit: 'def5678',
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

    // 1) Доработка в активном worktree до публикации
    root.querySelector<HTMLButtonElement>('[data-testid="instruction-edit-toggle"]')?.click();
    fixture.detectChanges();
    const editInput = root.querySelector<HTMLTextAreaElement>(
      '[data-testid="instruction-edit-input"]',
    );
    if (!editInput) throw new Error('missing edit input');
    editInput.value = 'Поправь отступ кнопки';
    editInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="instruction-edit-send"]')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(sentEdits).toEqual([
      { jobId: DEMO_INSTRUCTION.agentJobId ?? '', text: 'Поправь отступ кнопки' },
    ]);

    // Возвращаем карточку в DEMO_READY событием от сервера и публикуем в main
    fixture.componentInstance.instruction.set(DEMO_INSTRUCTION);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="instruction-publish-main"]')?.click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="instruction-revert"]')).not.toBeNull();
    });

    // 2) Двухшаговый откат после публикации
    const revertBtn = root.querySelector<HTMLButtonElement>('[data-testid="instruction-revert"]');
    revertBtn?.click(); // 1-й клик — подтверждение
    fixture.detectChanges();
    expect(revertedPubs).toHaveLength(0);

    revertBtn?.click(); // 2-й клик — откат в main
    await vi.waitFor(async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      expect(revertedPubs).toEqual([pubId]);
      expect(root.querySelector('[data-testid="instruction-reverted"]')?.textContent).toContain(
        'def5678',
      );
    });
  });
});
