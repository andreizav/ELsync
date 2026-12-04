import { TestBed } from '@angular/core/testing';
import { FOLDER_TREE, WORKFLOW_ID } from '../../testing/fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { WorkflowTreeComponent } from './workflow-tree.component';

describe('WorkflowTreeComponent', () => {
  async function render(selected: string | null = null) {
    await TestBed.configureTestingModule({
      imports: [WorkflowTreeComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(WorkflowTreeComponent);
    fixture.componentRef.setInput('folders', FOLDER_TREE);
    fixture.componentRef.setInput('selectedWorkflowId', selected);
    await fixture.whenStable();
    return fixture;
  }

  it('рендерит папки (включая вложенные) и сценарии со статусами', async () => {
    const root = (await render()).nativeElement as HTMLElement;
    const text = root.textContent ?? '';
    expect(text).toContain('Фото');
    expect(text).toContain('Документы');

    const workflows = [...root.querySelectorAll<HTMLElement>('[data-workflow-id]')];
    expect(workflows.map((li) => li.dataset['workflowStatus'])).toEqual([
      'DEMO',
      'PUBLISHED',
      'DRAFT',
    ]);
    const demo = workflows[0];
    expect(demo?.textContent).toContain('Ч/б фото');
    expect(demo?.textContent).toContain('DEMO');
    expect(workflows[1]?.textContent).toContain('Опубликовано');
  });

  it('выделяет текущий сценарий и сообщает о выборе', async () => {
    const fixture = await render(WORKFLOW_ID);
    const root = fixture.nativeElement as HTMLElement;
    const selected = root.querySelector(
      `[data-workflow-id="${WORKFLOW_ID}"] [aria-current="page"]`,
    );
    expect(selected).not.toBeNull();

    const picked: string[] = [];
    fixture.componentInstance.selectWorkflow.subscribe((id) => picked.push(id));
    (selected as HTMLButtonElement).click();
    expect(picked).toEqual([WORKFLOW_ID]);
  });

  it('кнопка «+ Создать сценарий» закреплена внизу панели', async () => {
    const root = (await render()).nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="create-workflow-btn"]')).not.toBeNull();
  });
  it('пустая папка предлагает создать сценарий прямо в ней', async () => {
    await TestBed.configureTestingModule({
      imports: [WorkflowTreeComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(WorkflowTreeComponent);
    fixture.componentRef.setInput('folders', [
      { id: 'f-empty', name: 'rule1', parentId: null, sortOrder: 0, children: [], routines: [] },
    ]);
    await fixture.whenStable();
    const picked: string[] = [];
    fixture.componentInstance.createWorkflowIn.subscribe((id) => picked.push(id));
    const btn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="tree-create-workflow-here"]',
    );
    expect(btn).not.toBeNull();
    btn?.click();
    expect(picked).toEqual(['f-empty']);
  });

  it('меню сценария содержит «Удалить» вместо «Архивировать» и эмитит deleteWorkflow', async () => {
    const fixture = await render();
    const root = fixture.nativeElement as HTMLElement;
    const deleted: Array<{ id: string; name: string }> = [];
    fixture.componentInstance.deleteWorkflow.subscribe((v) => deleted.push(v));

    const firstRow = root.querySelector(`[data-workflow-id="${WORKFLOW_ID}"]`);
    const trigger = firstRow?.querySelectorAll('button')[1] as HTMLButtonElement | undefined;
    expect(trigger).toBeDefined();
    trigger?.click();
    await fixture.whenStable();

    const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(menuItems.map((el) => el.textContent?.trim())).not.toContain('Архивировать');
    const deleteBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="tree-delete-workflow"]',
    );
    expect(deleteBtn).not.toBeNull();
    deleteBtn?.click();
    expect(deleted).toEqual([{ id: WORKFLOW_ID, name: 'Ч/б фото' }]);
  });

  it('меню папки позволяет удалить папку, а нижнее меню — очистить проект', async () => {
    const fixture = await render();
    const root = fixture.nativeElement as HTMLElement;
    const deletedFolders: string[] = [];
    let resetCount = 0;
    fixture.componentInstance.deleteFolder.subscribe((f) => deletedFolders.push(f.id));
    fixture.componentInstance.resetProject.subscribe(() => {
      resetCount += 1;
    });

    const folderTrigger = root.querySelector<HTMLButtonElement>(
      '[data-testid="tree-folder-actions"]',
    );
    expect(folderTrigger).not.toBeNull();
    folderTrigger?.click();
    await fixture.whenStable();

    const deleteFolderBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="tree-delete-folder"]',
    );
    expect(deleteFolderBtn).not.toBeNull();
    deleteFolderBtn?.click();
    expect(deletedFolders).toEqual([FOLDER_TREE[0]?.id]);

    const moreBtn = root.querySelector<HTMLButtonElement>('[data-testid="tree-more"]');
    moreBtn?.click();
    await fixture.whenStable();
    const resetBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="tree-reset-project"]',
    );
    expect(resetBtn).not.toBeNull();
    resetBtn?.click();
    expect(resetCount).toBe(1);
  });
});
