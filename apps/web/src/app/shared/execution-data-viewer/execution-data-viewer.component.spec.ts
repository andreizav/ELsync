import { TestBed } from '@angular/core/testing';
import type { INodeExecutionData } from '@elsync/shared';
import { EXECUTION_ITEMS } from '../../testing/execution-data-fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { ExecutionDataViewerComponent } from './execution-data-viewer.component';

describe('ExecutionDataViewerComponent (V3-03)', () => {
  async function render(items: INodeExecutionData[]) {
    await TestBed.configureTestingModule({
      imports: [ExecutionDataViewerComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(ExecutionDataViewerComponent);
    fixture.componentRef.setInput('items', items);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('показывает все виды items: json-дерево, бинарь, pairedItem, lineage', async () => {
    const root = await render(EXECUTION_ITEMS);
    const items = root.querySelectorAll('[data-testid="exec-item"]');
    expect(items).toHaveLength(EXECUTION_ITEMS.length);
    expect([...items].map((el) => el.getAttribute('data-kind'))).toEqual([
      'text',
      'json',
      'image',
      'file',
      'link',
      'alert',
    ]);

    const image = items[2] as HTMLElement;
    expect(image.querySelectorAll('[data-testid="exec-binary"]')).toHaveLength(2);
    expect(image.textContent).toContain('IMG_0412-bw.jpg');
    expect(image.textContent).toContain('image/jpeg');
    expect(image.textContent).toContain('1.8 МБ');
    expect(image.textContent).toContain('sha256 9c1185a5c5e9…');

    expect(items[3]?.textContent).toContain('Google Drive · 1ZxQ-mock-file');
    expect(items[3]?.textContent).toContain('json пуст');
    expect(items[4]?.querySelector('[data-testid="exec-paired"]')?.textContent).toContain(
      '← вход 1, item 0',
    );
    expect(items[1]?.querySelector('[data-testid="exec-lineage"]')?.textContent).toContain(
      'корень',
    );
    expect(items[1]?.textContent).toContain('model=claude-haiku-5-5');
    expect(items[1]?.querySelectorAll('[data-testid="json-leaf"]').length).toBeGreaterThan(5);
  });

  it('пустой батч — заглушка', async () => {
    expect((await render([])).querySelector('[data-testid="exec-empty"]')).not.toBeNull();
  });

  it('item вне графа (без meta) — пометка api/mcp', async () => {
    const root = await render([{ json: { a: 1 } }]);
    expect(root.textContent).toContain('Без meta');
  });
});
