import { TestBed } from '@angular/core/testing';
import type { PublicationView } from '@elsync/shared';
import { provideWebTest } from '../../testing/test-providers';
import { MOCK_PUBLICATIONS } from '../../testing/mock-fixtures';
import { PublicationsPageComponent } from './publications-page.component';

describe('Публикации: список влитых в main веток и безопасный откат', () => {
  it('показывает публикации; откат — со второго клика, откаченная помечена', async () => {
    const reverted = vi.fn();
    await TestBed.configureTestingModule({
      imports: [PublicationsPageComponent],
      providers: [
        ...provideWebTest({
          api: {
            listPublications: () => Promise.resolve(MOCK_PUBLICATIONS.map((p) => ({ ...p }))),
            revertPublication: (id: string) => {
              reverted(id);
              const pub = MOCK_PUBLICATIONS.find((p) => p.id === id) as PublicationView;
              const publication = {
                ...pub,
                revertCommit: 'eeee1234',
                revertedAt: '2026-12-04T12:00:00.000Z',
              };
              return Promise.resolve({ publication, revertCommit: 'eeee1234' });
            },
          },
        }),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(PublicationsPageComponent);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelectorAll('[data-testid="publication-item"]')).toHaveLength(3);
    });
    // Уже откаченная — без кнопки отката.
    expect(root.querySelectorAll('[data-testid="publication-revert"]')).toHaveLength(2);
    expect(root.textContent).toContain('feat/chat-composer-indicator');

    const button = root.querySelector<HTMLButtonElement>('[data-testid="publication-revert"]');
    button?.click();
    await fixture.whenStable();
    expect(reverted).not.toHaveBeenCalled();
    expect(button?.textContent).toContain('Откатить в main?');

    button?.click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(reverted).toHaveBeenCalledWith(MOCK_PUBLICATIONS[0]?.id);
      expect(root.querySelectorAll('[data-reverted="true"]')).toHaveLength(2);
    });
  });

  it('пустой список', async () => {
    await TestBed.configureTestingModule({
      imports: [PublicationsPageComponent],
      providers: [...provideWebTest({ api: { listPublications: () => Promise.resolve([]) } })],
    }).compileComponents();
    const fixture = TestBed.createComponent(PublicationsPageComponent);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="publications-empty"]')).not.toBeNull();
    });
  });
});
