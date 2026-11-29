import { type EnvironmentProviders, type Provider } from '@angular/core';
import {
  TranslateLoader,
  type TranslationObject,
  provideTranslateService,
} from '@ngx-translate/core';
import { Observable, of } from 'rxjs';
import en from '../../assets/i18n/en.json';
import ru from '../../assets/i18n/ru.json';

class StaticTranslateLoader implements TranslateLoader {
  getTranslation(lang: string): Observable<TranslationObject> {
    if (lang === 'en') return of(en as TranslationObject);
    return of(ru as TranslationObject);
  }
}

export function provideTestTranslate(
  lang: 'ru' | 'en' = 'ru',
): (Provider | EnvironmentProviders)[] {
  return [
    provideTranslateService({
      lang,
      fallbackLang: 'ru',
      loader: { provide: TranslateLoader, useClass: StaticTranslateLoader },
    }),
  ];
}
