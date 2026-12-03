import { TestBed } from '@angular/core/testing';
import type { WorkersHealth } from '@elsync/shared';
import { provideWebTest } from '../../testing/test-providers';
import { QueueModeBadgeComponent } from './queue-mode-badge.component';

describe('QueueModeBadgeComponent (V3-12)', () => {
  async function render(workers: WorkersHealth | null, role: 'main' | 'all' | null = 'main') {
    await TestBed.configureTestingModule({
      imports: [QueueModeBadgeComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(QueueModeBadgeComponent);
    fixture.componentRef.setInput('workers', workers);
    fixture.componentRef.setInput('processRole', role);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('main ● · workers 2 ● — зелёный при живых воркерах', async () => {
    const root = await render({ status: 'ok', alive: 2, busy: 0, role: 'main' });
    const badge = root.querySelector('[data-testid="queue-mode-badge"]');
    expect(badge?.getAttribute('data-status')).toBe('ok');
    expect(badge?.textContent).toContain('main');
    expect(root.querySelector('[data-testid="queue-mode-workers"]')?.textContent).toContain('2');
    expect(root.querySelector('[data-testid="queue-mode-degraded"]')).toBeNull();
    expect(root.querySelector('.bg-\\[var\\(--el-demo\\)\\]')).toBeNull();
  });

  it('падение воркеров → жёлтый degraded', async () => {
    const root = await render({ status: 'degraded', alive: 0, busy: 0, role: 'main' });
    expect(
      root.querySelector('[data-testid="queue-mode-badge"]')?.getAttribute('data-status'),
    ).toBe('degraded');
    expect(root.querySelector('[data-testid="queue-mode-degraded"]')).not.toBeNull();
    expect(root.querySelector('.bg-\\[var\\(--el-demo\\)\\]')).not.toBeNull();
  });

  it('роль all и занятые воркеры', async () => {
    const root = await render({ status: 'ok', alive: 1, busy: 3, role: 'all' }, 'all');
    expect(root.textContent).toContain('all');
    expect(root.textContent).toContain('3');
  });

  it('без данных health индикатора нет', async () => {
    const root = await render(null, null);
    expect(root.querySelector('[data-testid="queue-mode-badge"]')).toBeNull();
  });
});
