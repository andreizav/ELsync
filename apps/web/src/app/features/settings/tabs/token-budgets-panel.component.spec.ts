import { TestBed } from '@angular/core/testing';
import type { UpsertTokenBudgetRequest } from '@elsync/shared';
import { hottestBudget } from '../../../core/shell-store.service';
import { MOCK_TOKEN_BUDGETS } from '../../../testing/mock-fixtures';
import { provideWebTest } from '../../../testing/test-providers';
import { TokenBudgetsPanelComponent } from './token-budgets-panel.component';

describe('TokenBudgetsPanelComponent (V3-17)', () => {
  async function render(options: { staticBudgets?: boolean } = {}) {
    const puts: UpsertTokenBudgetRequest[] = [];
    let listCalls = 0;
    await TestBed.configureTestingModule({
      imports: [TokenBudgetsPanelComponent],
      providers: provideWebTest({
        api: {
          listTokenBudgets: () => {
            listCalls += 1;
            return Promise.resolve(MOCK_TOKEN_BUDGETS);
          },
          putTokenBudget: (body: UpsertTokenBudgetRequest) => {
            puts.push(body);
            return Promise.resolve(MOCK_TOKEN_BUDGETS[0]);
          },
        },
      }),
    }).compileComponents();
    const fixture = TestBed.createComponent(TokenBudgetsPanelComponent);
    if (options.staticBudgets) fixture.componentRef.setInput('staticBudgets', MOCK_TOKEN_BUDGETS);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelectorAll('[data-testid="token-budget-row"]')).toHaveLength(3);
    });
    return { fixture, root, puts, listCalls: () => listCalls };
  }

  it('строки бюджетов с уровнями ok / warning / exceeded и процентами', async () => {
    const { root } = await render();
    const rows = [...root.querySelectorAll<HTMLElement>('[data-testid="token-budget-row"]')];
    expect(rows.map((r) => r.dataset['level'])).toEqual(['warning', 'ok', 'exceeded']);
    expect(rows[0]?.textContent).toContain('83%');
    expect(rows[2]?.textContent).toContain('107%');
    expect(rows[0]?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '83',
    );
  });

  it('форма: порог в процентах → warnRatio, сохранение через PUT /token-budgets', async () => {
    const { fixture, puts } = await render();
    const panel = fixture.componentInstance;
    panel.scope.set('session');
    panel.scopeId.set(' thread-7 ');
    panel.maxTokens.set(50_000);
    panel.maxCostUsd.set('2,5');
    panel.warnPercent.set(75);
    panel.onLimitAction.set('switch_to_local');
    await panel.save();
    expect(puts).toEqual([
      {
        scope: 'session',
        scopeId: 'thread-7',
        maxTokens: 50_000,
        maxCostUsd: '2.5',
        warnRatio: 0.75,
        onLimitAction: 'switch_to_local',
      },
    ]);
    expect(panel.error()).toBeNull();
  });

  it('без лимитов — ошибка валидации, запроса нет', async () => {
    const { fixture, root, puts } = await render();
    await fixture.componentInstance.save();
    fixture.detectChanges();
    expect(puts).toEqual([]);
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('staticBudgets (/lab): только чтение — без формы и без запроса к API', async () => {
    const { root, listCalls } = await render({ staticBudgets: true });
    expect(root.querySelector('[data-testid="token-budget-form"]')).toBeNull();
    expect(listCalls()).toBe(0);
  });

  it('hottestBudget — бюджет с максимальной долей', () => {
    expect(hottestBudget(MOCK_TOKEN_BUDGETS)).toEqual({
      scope: 'job',
      ratio: 1.065,
      level: 'exceeded',
    });
    expect(hottestBudget([])).toBeNull();
  });
});
