import { TestBed } from '@angular/core/testing';
import type { SandboxEvalResponse } from '@elsync/shared';
import { vi } from 'vitest';
import { ApiService } from '../../core/api.service';
import { provideWebTest } from '../../testing/test-providers';
import { QuickJsInspectorComponent } from './quickjs-inspector.component';

describe('QuickJsInspectorComponent (V3-16)', () => {
  it('выполняет evalSandbox на входе и показывает результат, логи и длительность', async () => {
    const response: SandboxEvalResponse = {
      ok: true,
      items: [{ json: { tag: 'ok', count: 2 } }],
      logs: ['line-1'],
      durationMs: 14,
    };
    const evalSandbox = vi.fn().mockResolvedValue(response);

    await TestBed.configureTestingModule({
      imports: [QuickJsInspectorComponent],
      providers: [...provideWebTest(), { provide: ApiService, useValue: { evalSandbox } }],
    }).compileComponents();

    const fixture = TestBed.createComponent(QuickJsInspectorComponent);
    fixture.componentRef.setInput('initialCode', 'return items;');
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('[data-testid="quickjs-eval-btn"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(evalSandbox).toHaveBeenCalledWith({
      code: 'return items;',
      items: [{ json: { file: 'photo.jpg', sizeKb: 840 } }],
    });
    expect(root.querySelector('[data-testid="quickjs-duration"]')?.textContent).toContain('14');
    expect(root.querySelector('[data-testid="quickjs-logs"]')?.textContent).toContain('line-1');
    expect(root.querySelector('[data-testid="quickjs-output"]')).not.toBeNull();
  });

  it('показывает ошибку песочницы с кодом и номером строки', async () => {
    const evalSandbox = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'SANDBOX_TIMEOUT', message: 'Превышен таймаут', line: 4 },
      logs: [],
      durationMs: 80,
    } satisfies SandboxEvalResponse);

    await TestBed.configureTestingModule({
      imports: [QuickJsInspectorComponent],
      providers: [...provideWebTest(), { provide: ApiService, useValue: { evalSandbox } }],
    }).compileComponents();

    const fixture = TestBed.createComponent(QuickJsInspectorComponent);
    await fixture.whenStable();

    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('[data-testid="quickjs-eval-btn"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    const err = root.querySelector('[data-testid="quickjs-error"]');
    expect(err?.textContent).toContain('SANDBOX_TIMEOUT');
    expect(err?.textContent).toContain('4');
  });
});
