import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { App } from './app';
import { provideWebTest } from './testing/test-providers';

@Component({ selector: 'els-test-stub', template: '' })
class StubComponent {}

describe('App (оболочка §16.1, V3-09)', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: provideWebTest({
        routes: [
          { path: '', pathMatch: 'full', component: StubComponent },
          { path: 'workflows', component: StubComponent },
          { path: 'workflows/:id', component: StubComponent },
          { path: 'alerts', component: StubComponent },
        ],
      }),
    }).compileComponents();
  });

  async function render() {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const root = fixture.nativeElement as HTMLElement;
    const go = async (url: string) => {
      await router.navigateByUrl(url);
      await fixture.whenStable();
    };
    return { fixture, root, go };
  }

  it('рендерит строку статуса, рейку навигации, нижнюю навигацию и router-outlet', async () => {
    const { root, go } = await render();
    await go('/');
    expect(root.querySelector('.shell els-top-bar')).not.toBeNull();
    expect(root.querySelector('.shell router-outlet')).not.toBeNull();
    const rail = root.querySelector('[data-testid="nav-rail"]');
    expect(rail?.querySelectorAll('a')).toHaveLength(7);
    expect(rail?.querySelector('[data-testid="nav-publications"]')?.getAttribute('href')).toBe(
      '/publications',
    );
    expect(rail?.querySelector('[data-testid="nav-console"]')?.getAttribute('href')).toBe('/');
    expect(root.querySelector('[data-testid="bottom-nav"]')).not.toBeNull();
  });

  it('дерево сценариев: раскрыто на /workflows, на пульте — выезжающая панель по кнопке', async () => {
    const { fixture, root, go } = await render();
    await go('/workflows');
    await vi.waitFor(() => expect(root.querySelector('els-workflow-tree')).not.toBeNull());
    expect(fixture.componentInstance.treeDocked()).toBe(true);

    await go('/');
    expect(root.querySelector('[data-testid="tree-panel"]')).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="tree-toggle"]')?.click();
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="tree-panel"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="tree-backdrop"]')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="tree-backdrop"]')?.click();
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="tree-panel"]')).toBeNull();
  });

  it('V3-11b: панель с подписями; в редакторе сценария свёрнута; выбор пользователя запоминается', async () => {
    localStorage.removeItem('els.nav.collapsed');
    const { fixture, root, go } = await render();
    await go('/');
    const rail = () => root.querySelector('[data-testid="nav-rail"]');
    expect(rail()?.querySelector('[data-testid="nav-workflows"]')?.textContent).toContain(
      'Сценарии',
    );
    await go('/workflows/01937a5e-0001-7000-8000-000000000001');
    expect(rail()?.getAttribute('data-collapsed')).toBe('true');

    root.querySelector<HTMLButtonElement>('[data-testid="nav-collapse"]')?.click();
    await fixture.whenStable();
    expect(rail()?.getAttribute('data-collapsed')).toBe('false');
    expect(localStorage.getItem('els.nav.collapsed')).toBe('false');
    localStorage.removeItem('els.nav.collapsed');
  });
});
