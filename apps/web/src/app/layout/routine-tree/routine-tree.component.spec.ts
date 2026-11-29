import { TestBed } from '@angular/core/testing';
import { FOLDER_TREE, ROUTINE_ID } from '../../testing/fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { RoutineTreeComponent } from './routine-tree.component';

describe('RoutineTreeComponent', () => {
  async function render(selected: string | null = null) {
    await TestBed.configureTestingModule({
      imports: [RoutineTreeComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(RoutineTreeComponent);
    fixture.componentRef.setInput('folders', FOLDER_TREE);
    fixture.componentRef.setInput('selectedRoutineId', selected);
    await fixture.whenStable();
    return fixture;
  }

  it('рендерит папки (включая вложенные) и рутины со статусами', async () => {
    const root = (await render()).nativeElement as HTMLElement;
    const text = root.textContent ?? '';
    expect(text).toContain('Фото');
    expect(text).toContain('Документы');

    const routines = [...root.querySelectorAll<HTMLElement>('[data-routine-id]')];
    expect(routines.map((li) => li.dataset['routineStatus'])).toEqual([
      'DEMO',
      'PUBLISHED',
      'DRAFT',
    ]);
    const demo = routines[0];
    expect(demo?.textContent).toContain('Ч/б фото');
    expect(demo?.textContent).toContain('DEMO');
    expect(routines[1]?.textContent).toContain('Опубликовано');
  });

  it('выделяет текущую рутину и сообщает о выборе', async () => {
    const fixture = await render(ROUTINE_ID);
    const root = fixture.nativeElement as HTMLElement;
    const selected = root.querySelector(`[data-routine-id="${ROUTINE_ID}"] [aria-current="page"]`);
    expect(selected).not.toBeNull();

    const picked: string[] = [];
    fixture.componentInstance.selectRoutine.subscribe((id) => picked.push(id));
    (selected as HTMLButtonElement).click();
    expect(picked).toEqual([ROUTINE_ID]);
  });

  it('кнопка «+ Создать рутину» закреплена внизу панели', async () => {
    const root = (await render()).nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="create-routine-btn"]')).not.toBeNull();
  });
});
