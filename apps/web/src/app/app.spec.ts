import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { provideWebTest } from './testing/test-providers';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: provideWebTest(),
    }).compileComponents();
  });

  it('рендерит оболочку: верхняя панель, дерево и router-outlet', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('.shell')).not.toBeNull();
    expect(root.querySelector('.shell els-top-bar')).not.toBeNull();
    expect(root.querySelector('.shell els-workflow-tree')).not.toBeNull();
    expect(root.querySelector('.shell router-outlet')).not.toBeNull();
  });
});
