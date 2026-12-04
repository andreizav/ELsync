import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';
import { provideWebTest } from '../testing/test-providers';
import {
  ConfirmDeleteDialogComponent,
  type ConfirmDeleteDialogData,
} from './confirm-delete-dialog.component';

describe('ConfirmDeleteDialogComponent', () => {
  async function setup(perform: () => Promise<void>) {
    const close = vi.fn();
    const data: ConfirmDeleteDialogData = {
      title: 'Удалить сценарий',
      body: 'Удалить сценарий «Ч/б фото»?',
      confirmLabel: 'Удалить',
      perform,
    };
    await TestBed.configureTestingModule({
      imports: [ConfirmDeleteDialogComponent],
      providers: [
        ...provideWebTest(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ConfirmDeleteDialogComponent);
    await fixture.whenStable();
    return { fixture, close };
  }

  it('выполняет perform и закрывает диалог с true при подтверждении', async () => {
    const perform = vi.fn(async () => undefined);
    const { fixture, close } = await setup(perform);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Удалить сценарий «Ч/б фото»?');

    root.querySelector<HTMLButtonElement>('[data-testid="confirm-delete-submit"]')?.click();
    await fixture.whenStable();

    expect(perform).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(true);
  });

  it('показывает ошибку и не закрывает диалог при сбое удаления', async () => {
    const perform = vi.fn(async () => {
      throw new Error('Ошибка сети');
    });
    const { fixture, close } = await setup(perform);
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="confirm-delete-submit"]')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(close).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="confirm-delete-error"]')?.textContent).toContain(
      'Ошибка сети',
    );
  });
});
