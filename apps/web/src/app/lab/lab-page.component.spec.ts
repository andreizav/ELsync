import { provideHttpClient, withInterceptors } from '@angular/common/http';
import type { EnvironmentProviders, Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { mockApiInterceptor } from '../dev/mock-api/mock-api.interceptor';
import { MockBackend } from '../dev/mock-api/mock-backend';
import { provideWebTest } from '../testing/test-providers';
import { LabPageComponent } from './lab-page.component';
import { LAB_SECTIONS } from './lab-sections';

describe('LabPageComponent (/lab, V3-01)', () => {
  async function open(
    url: string,
    withMock = true,
    extra: Provider[] | EnvironmentProviders[] = [],
  ) {
    window.__ELSYNC_MOCK__ = { latencyMs: 0, simulateRuns: false };
    TestBed.configureTestingModule({
      providers: [
        ...provideWebTest(),
        provideRouter([{ path: 'lab', component: LabPageComponent }]),
        ...(withMock ? [MockBackend] : []),
        ...extra,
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

  it('V3-06: API V3 Probe — контракты V3 и Deprecation у алиасов V2', async () => {
    // Проба ходит в HttpClient напрямую: подключаем перехватчик mock-API, как в `pnpm dev:ui`.
    const { harness, root } = await open('/lab?ticket=V3-06', true, [
      provideHttpClient(withInterceptors([mockApiInterceptor])),
    ]);
    expect(sectionsIn(root)).toEqual(['api-v3-probe']);
    const rows = () => [...root.querySelectorAll('[data-testid="api-probe-row"]')];
    for (let i = 0; i < 50 && rows().length < 6; i++) {
      await new Promise((r) => setTimeout(r, 10));
      harness.detectChanges();
    }
    const byPath = new Map(
      rows().map((row) => [
        row.getAttribute('data-path') ?? '',
        {
          contract: row.querySelector('[data-testid="api-probe-contract"]')?.textContent?.trim(),
          deprecation: row
            .querySelector('[data-testid="api-probe-deprecation"]')
            ?.textContent?.trim(),
        },
      ]),
    );
    expect([...byPath.keys()]).toHaveLength(6);
    expect(byPath.get('/workflows')).toEqual({ contract: 'V3 ✓', deprecation: '—' });
    expect(byPath.get('/nodes')).toEqual({ contract: 'V3 ✓', deprecation: '—' });
    expect(byPath.get('/elements')).toEqual({ contract: 'V2', deprecation: 'true' });
    expect(
      [...byPath.entries()].filter(([path]) => path.startsWith('/workflows/')).map(([, v]) => v),
    ).toEqual([
      { contract: 'V3 ✓', deprecation: '—' },
      { contract: 'V3 ✓', deprecation: '—' },
    ]);
  });

  it('без mock-API (pnpm dev) показывает предупреждение', async () => {
    const { root } = await open('/lab?section=top-bar', false);
    expect(root.querySelector('[data-testid="lab-no-mock"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="lab-realtime-simulator"]')).toBeNull();
  });

  it('V3-08: секция agent-worktree-v3 показывает ветки feat/workflow-* / feat/node-* и allowlist V3', async () => {
    const { root } = await open('/lab?ticket=V3-08');
    expect(sectionsIn(root)).toEqual(['agent-worktree-v3']);
    const text = root.querySelector('[data-testid="agent-worktree-v3"]')?.textContent ?? '';
    expect(text).toContain('feat/workflow-bw-photos');
    expect(text).toContain('feat/node-image.grayscale.action');
    expect(text).toContain('apps/server/src/nodes/**');
    expect(text).toContain('.claude/skills/workflows/**');
  });
});
