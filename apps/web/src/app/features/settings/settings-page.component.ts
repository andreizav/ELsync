import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { type AppLang, I18nService } from '../../core/i18n.service';

/** Заглушка экрана настроек с переключателем языка RU/EN (полные вкладки в T10, §14.5, §14.7). */
@Component({
  selector: 'els-settings-page',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full flex-col overflow-y-auto bg-[var(--el-bg-canvas)] p-6 text-[var(--el-text)]"
    >
      <div class="border-b border-[var(--el-border)] pb-4">
        <h1 class="text-lg font-semibold">{{ 'SETTINGS.TITLE' | translate }}</h1>
        <p class="mt-0.5 text-xs text-[var(--el-text-muted)]">
          {{ 'SETTINGS.SUBTITLE' | translate }}
        </p>
      </div>

      <div
        class="mt-6 max-w-lg rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-4"
      >
        <h2 class="text-sm font-semibold text-[var(--el-text)]">
          {{ 'SETTINGS.LANGUAGE_SECTION' | translate }}
        </h2>
        <div
          class="mt-3 flex gap-2"
          role="group"
          [attr.aria-label]="'APP.LANGUAGE.LABEL' | translate"
        >
          @for (item of langs; track item) {
            <button
              type="button"
              class="rounded-[var(--el-radius)] border px-3 py-1.5 text-xs font-medium"
              [class.border-[var(--el-accent)]]="i18n.lang() === item"
              [class.bg-[rgba(47,129,247,0.16)]]="i18n.lang() === item"
              [class.border-[var(--el-border)]]="i18n.lang() !== item"
              [attr.aria-pressed]="i18n.lang() === item"
              (click)="setLanguage(item)"
            >
              {{ (item === 'ru' ? 'APP.LANGUAGE.RU' : 'APP.LANGUAGE.EN') | translate }}
            </button>
          }
        </div>
      </div>

      <p
        class="mt-4 max-w-lg rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-4 py-3 text-xs text-[var(--el-text-muted)]"
      >
        {{ 'SETTINGS.T10_STUB' | translate }}
      </p>
    </section>
  `,
})
export class SettingsPageComponent {
  readonly i18n = inject(I18nService);
  readonly langs: readonly AppLang[] = ['ru', 'en'];

  setLanguage(lang: AppLang): void {
    void this.i18n.setLang(lang);
  }
}
