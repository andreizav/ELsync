import { TestBed } from '@angular/core/testing';
import { CHAT_ATTACHMENT_MAX_TOTAL_BYTES } from '@elsync/shared';
import type { ChatTargetOption } from '../../core/connected-models.service';
import { provideWebTest } from '../../testing/test-providers';
import { ChatComposerComponent, type ComposerSubmit } from './chat-composer.component';
import { formatContextWindow } from './model-picker.component';

const OPTION: ChatTargetOption = {
  key: 'provider:p1:qwen',
  label: '[LM Studio] LM Studio: qwen',
  target: { type: 'provider', providerId: '01937a5e-00aa-7000-8000-0000000000aa', modelId: 'qwen' },
  modelName: 'qwen',
  sourceName: 'LM Studio',
  group: 'local',
  contextWindow: 1_000,
};

describe('ChatComposerComponent (V3-11b)', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [ChatComposerComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(ChatComposerComponent);
    fixture.componentRef.setInput('options', [OPTION]);
    fixture.componentRef.setInput('selectedKey', OPTION.key);
    const sent: ComposerSubmit[] = [];
    fixture.componentInstance.send.subscribe((s) => sent.push(s));
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement, sent };
  }

  it('Enter отправляет текст и вложения, Shift+Enter — нет; пустой текст не отправляется', async () => {
    const { fixture, root, sent } = await render();
    const send = root.querySelector<HTMLButtonElement>('[data-testid="chat-send"]');
    expect(send?.disabled).toBe(true);

    fixture.componentInstance.text.set('Разбери план');
    await fixture.componentInstance.addFiles([
      new File(['# План\nшаг 1'], 'plan.md', { type: 'text/markdown' }),
    ]);
    await fixture.whenStable();
    expect(root.querySelectorAll('[data-testid="composer-attachment"]')).toHaveLength(1);

    const textarea = root.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"]');
    textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    expect(sent).toHaveLength(0);
    textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe('Разбери план');
    expect(sent[0]?.attachments[0]).toMatchObject({ name: 'plan.md', text: '# План\nшаг 1' });
  });

  it('вложения: бинарный файл и превышение 256 КБ отклоняются с понятной ошибкой', async () => {
    const { fixture, root } = await render();
    await fixture.componentInstance.addFiles([new File(['%PDF\u0000\u0001'], 'scan.pdf')]);
    await fixture.componentInstance.addFiles([
      new File(['x'.repeat(CHAT_ATTACHMENT_MAX_TOTAL_BYTES + 1)], 'big.log'),
    ]);
    await fixture.whenStable();
    expect(fixture.componentInstance.attachments()).toHaveLength(0);
    expect(root.querySelector('[data-testid="composer-attach-error"]')?.textContent).toContain(
      'big.log',
    );
  });

  it('индикатор контекста: история + черновик против окна модели, уровни 80 % и 100 %', async () => {
    const { fixture, root } = await render();
    fixture.componentRef.setInput('usedTokens', 500);
    await fixture.whenStable();
    const ring = () => root.querySelector('[data-testid="composer-context"]');
    expect(ring()?.getAttribute('data-level')).toBe('ok');
    expect(root.querySelector('[data-testid="composer-context-percent"]')?.textContent).toContain(
      '50%',
    );
    fixture.componentRef.setInput('usedTokens', 850);
    await fixture.whenStable();
    expect(ring()?.getAttribute('data-level')).toBe('warning');
    fixture.componentInstance.text.set('x'.repeat(800));
    await fixture.whenStable();
    expect(ring()?.getAttribute('data-level')).toBe('full');
  });

  it('занятость ассистента блокирует отправку; формат окна контекста', async () => {
    const { fixture, root } = await render();
    fixture.componentInstance.text.set('ещё');
    fixture.componentRef.setInput('busy', true);
    await fixture.whenStable();
    expect(root.querySelector<HTMLButtonElement>('[data-testid="chat-send"]')?.disabled).toBe(true);
    expect(formatContextWindow(32_768)).toBe('33K');
    expect(formatContextWindow(200_000)).toBe('200K');
    expect(formatContextWindow(1_000_000)).toBe('1M');
  });
});
