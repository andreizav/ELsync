import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import type { ConsoleSettingsSection } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { type AppLang, I18nService } from '../../core/i18n.service';
import { AddSettingPromptComponent } from '../settings/add-setting-prompt.component';
import { AdditionalTabComponent } from '../settings/tabs/additional-tab.component';
import { CliAgentsTabComponent } from '../settings/tabs/cli-agents-tab.component';
import { IntegrationsTabComponent } from '../settings/tabs/integrations-tab.component';
import { ModelsTabComponent } from '../settings/tabs/models-tab.component';
import { PricesTabComponent } from '../settings/tabs/prices-tab.component';
import { ProvidersTabComponent } from '../settings/tabs/providers-tab.component';
import { UsageTabComponent } from '../settings/tabs/usage-tab.component';

/**
 * Раздел настроек внутри пульта (V3-11a): та же форма, что на странице настроек, плюс
 * «Добавить настройку» голосом/текстом — настройку можно завести, не уходя из чата.
 */
@Component({
  selector: 'els-phone-settings-screen',
  imports: [
    TranslatePipe,
    AddSettingPromptComponent,
    AdditionalTabComponent,
    CliAgentsTabComponent,
    IntegrationsTabComponent,
    ModelsTabComponent,
    PricesTabComponent,
    ProvidersTabComponent,
    UsageTabComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex h-full flex-col overflow-y-auto px-4 pb-4 text-xs"
      data-testid="phone-settings-screen"
      [attr.data-section]="section()"
    >
      <h2 class="pb-3 pt-1 text-base font-semibold text-[var(--el-text)]">
        {{ 'SETTINGS.TAB.' + section() | translate }}
      </h2>
      @switch (section()) {
        @case ('providers') {
          <els-providers-tab />
        }
        @case ('models') {
          <els-models-tab />
        }
        @case ('prices') {
          <els-prices-tab />
        }
        @case ('usage') {
          <els-usage-tab />
        }
        @case ('cli') {
          <els-cli-agents-tab />
        }
        @case ('integrations') {
          <els-integrations-tab />
        }
        @case ('additional') {
          <els-additional-tab />
        }
        @default {
          <div class="flex gap-2" role="group" [attr.aria-label]="'APP.LANGUAGE.LABEL' | translate">
            @for (item of langs; track item) {
              <button
                type="button"
                class="els-btn"
                [class.border-[var(--el-accent)]]="i18n.lang() === item"
                [attr.aria-pressed]="i18n.lang() === item"
                (click)="i18n.setLang(item)"
              >
                {{ (item === 'ru' ? 'APP.LANGUAGE.RU' : 'APP.LANGUAGE.EN') | translate }}
              </button>
            }
          </div>
        }
      }
      <els-add-setting-prompt />
    </div>
  `,
})
export class PhoneSettingsScreenComponent {
  readonly i18n = inject(I18nService);
  readonly section = input.required<ConsoleSettingsSection>();
  readonly langs: readonly AppLang[] = ['ru', 'en'];
}
