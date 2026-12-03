import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { MockBackend } from '../dev/mock-api/mock-backend';
import { provideWebTest } from '../testing/test-providers';
import { LabPageComponent } from './lab-page.component';
import { LAB_SECTIONS } from './lab-sections';

describe('LabPageComponent (/lab, V3-01)', () => {
  async function open(url: string, withMock = true) {
    window.__ELSYNC_MOCK__ = { latencyMs: 0, simulateRuns: false };
    TestBed.configureTestingModule({
      providers: [
        ...provideWebTest(),
        provideRouter([{ path: 'lab', component: LabPageComponent }]),
        ...(withMock ? [MockBackend] : []),
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    await harness.fixture.whenStable();
    return { harness, root: harness.routeNativeElement as HTMLElement };
  }

  afterEach(() => {
    delete window.__ELSYNC_MOCK__;
  });

  const sectionsIn = (root: HTMLElement) =>
    [...root.querySelectorAll('[data-testid="lab-section"]')].map((el) =>
      el.getAttribute('data-section'),
    );

  it('фильтрует секции по тикету и показывает переключатель состояний', async () => {
    const { root } = await open('/lab?ticket=V3-01');
    expect(sectionsIn(root)).toEqual(
      LAB_SECTIONS.filter((s) => s.ticket === 'V3-01').map((s) => s.id),
    );
    expect(root.querySelectorAll('[data-testid="lab-state-switcher"] [data-state]')).toHaveLength(
      4,
    );
    expect(root.querySelector('[data-testid="lab-realtime-simulator"]')).not.toBeNull();
  });

  it('state=error включает сценарий mock-API; неподдерживаемое состояние → данные', async () => {
    const { root } = await open('/lab?section=run-step-log&state=error');
    expect(TestBed.inject(MockBackend).scenario()).toBe('error');
    expect(sectionsIn(root)).toEqual(['run-step-log']);
    expect(root.querySelector('[data-section="run-step-log"]')?.getAttribute('data-state')).toBe(
      'error',
    );

    await TestBed.inject(Router).navigateByUrl('/lab?section=user-input-card&state=error');
    await new Promise((r) => setTimeout(r));
    const card = root.ownerDocument.querySelector('[data-section="user-input-card"]');
    expect(card?.getAttribute('data-state')).toBe('populated');
  });

  it('V3-05: tenant owner в верхней панели и секция tenant-status', async () => {
    const { root } = await open('/lab?ticket=V3-05');
    expect(sectionsIn(root)).toEqual(['tenant-status']);
    expect(root.querySelector('[data-testid="tenant-status"]')?.textContent).toContain('owner');
    expect(root.querySelector('[data-testid="tenant-status"]')?.textContent).toContain(
      'workflow_runs',
    );

    await TestBed.inject(Router).navigateByUrl('/lab?section=top-bar');
    await new Promise((r) => setTimeout(r));
    const badge = root.ownerDocument.querySelector('[data-testid="tenant-badge"]');
    expect(badge?.textContent?.trim()).toBe('tenant: owner');
  });

  it('без mock-API (pnpm dev) показывает предупреждение', async () => {
    const { root } = await open('/lab?section=top-bar', false);
    expect(root.querySelector('[data-testid="lab-no-mock"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="lab-realtime-simulator"]')).toBeNull();
  });
});
