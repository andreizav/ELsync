import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  type ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { provideTranslateHttpLoader } from '@ngx-translate/http-loader';
import { routes } from './app.routes';
import { I18nService } from './core/i18n.service';
import { DEV_HTTP_INTERCEPTORS, DEV_PROVIDERS } from './dev/dev-tools';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideHttpClient(withInterceptors(DEV_HTTP_INTERCEPTORS)),
    provideTranslateService({
      lang: 'ru',
      fallbackLang: 'ru',
      loader: provideTranslateHttpLoader({
        prefix: '/assets/i18n/',
        suffix: '.json',
      }),
    }),
    provideAppInitializer(() => inject(I18nService).init()),
    ...DEV_PROVIDERS,
  ],
};
