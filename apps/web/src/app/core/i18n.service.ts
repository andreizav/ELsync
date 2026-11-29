import { DOCUMENT } from '@angular/common';
import { Injectable, inject, signal } from '@angular/core';
import type { LocalizedText } from '@elsync/shared';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

export type AppLang = 'ru' | 'en';

const LANG_STORAGE_KEY = 'elsync.lang';

/** Сервис локализации UI: RU по умолчанию, переключатель RU/EN и локализация манифестов (§14.7). */
@Injectable({ providedIn: 'root' })
export class I18nService {
  private readonly translate = inject(TranslateService);
  private readonly doc = inject(DOCUMENT);

  readonly lang = signal<AppLang>('ru');

  async init(): Promise<void> {
    const initial = this.readStoredLang();
    await this.setLang(initial);
  }

  async setLang(next: AppLang): Promise<void> {
    this.lang.set(next);
    this.doc.documentElement.lang = next;
    try {
      this.doc.defaultView?.localStorage?.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // localStorage может быть недоступен в приватном контексте
    }
    await firstValueFrom(this.translate.use(next));
  }

  localizedText(text: LocalizedText | string | undefined, fallback = ''): string {
    if (text === undefined) return fallback;
    if (typeof text === 'string') return text;
    return this.lang() === 'en' ? text.en || text.ru : text.ru || text.en;
  }

  private readStoredLang(): AppLang {
    try {
      const saved = this.doc.defaultView?.localStorage?.getItem(LANG_STORAGE_KEY);
      if (saved === 'ru' || saved === 'en') {
        return saved;
      }
    } catch {
      // игнорируем ошибки доступа к storage
    }
    return 'ru';
  }
}
