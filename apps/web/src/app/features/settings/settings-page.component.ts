import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';
import { type AppLang, I18nService } from '../../core/i18n.service';
import { PhoneConsoleService } from '../../core/phone-console.service';
import { AdditionalTabComponent } from './tabs/additional-tab.component';
import { CliAgentsTabComponent } from './tabs/cli-agents-tab.component';
import { IntegrationsTabComponent } from './tabs/integrations-tab.component';
import { ModelsTabComponent } from './tabs/models-tab.component';
import { PricesTabComponent } from './tabs/prices-tab.component';
import { ProvidersTabComponent } from './tabs/providers-tab.component';
import { UsageTabComponent } from './tabs/usage-tab.component';

const TABS = [
  'providers',
  'models',
  'prices',
  'usage',
  'cli',
  'integrations',
  'additional',
  'language',
] as const;
type SettingsTab = (typeof TABS)[number];

/** Настройки (§14.5): вкладка — в query `?tab=`; «Добавить настройку» — в пульте (V3-11a). */
@Component({
  selector: 'els-settings-page',
  imports: [
    TranslatePipe,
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
    <section
      class="flex h-full flex-col overflow-y-auto bg-[var(--el-bg-canvas)] p-6 text-[var(--el-text)]"
    >
      <h1 class="text-lg font-semibold">{{ 'SETTINGS.TITLE' | translate }}</h1>
      <nav class="mt-3 flex flex-wrap gap-1 border-b border-[var(--el-border)]" role="tablist">
        @for (item of tabs; track item) {
          <button
            type="button"
            role="tab"
            class="rounded-t px-3 py-1.5 text-xs"
            [attr.data-testid]="'settings-tab-' + item"
            [class.bg-[var(--el-bg-surface)]]="tab() === item"
            [class.text-[var(--el-accent)]]="tab() === item"
            [attr.aria-selected]="tab() === item"
            (click)="select(item)"
          >
            {{ 'SETTINGS.TAB.' + item | translate }}
          </button>
        }
      </nav>
      <div class="mt-4 max-w-5xl" role="tabpanel">
        @switch (tab()) {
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
            <div
              class="flex gap-2"
              role="group"
              [attr.aria-label]="'APP.LANGUAGE.LABEL' | translate"
            >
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
        <!-- V3-11a: новые настройки заводятся из пульта — форма раздела + «Добавить настройку». -->
        <button
          type="button"
          class="mt-6 text-xs text-[var(--el-accent)] hover:underline"
          data-testid="settings-open-in-phone"
          (click)="openInPhone()"
        >
          {{ 'PHONE.ADD_SETTING_IN_PHONE' | translate }}
        </button>
      </div>
    </section>
  `,
})
export class SettingsPageComponent {
  readonly i18n = inject(I18nService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly tabs = TABS;
  readonly langs: readonly AppLang[] = ['ru', 'en'];
  private readonly query = toSignal(this.route.queryParamMap.pipe(map((q) => q.get('tab'))));
  readonly tab = computed<SettingsTab>(() => {
    const value = this.query();
    return (TABS as readonly string[]).includes(value ?? '') ? (value as SettingsTab) : 'providers';
  });

  private readonly phone = inject(PhoneConsoleService);

  openInPhone(): void {
    this.phone.openScreen({ kind: 'settings', section: this.tab() });
  }

  select(tab: SettingsTab): void {
    void this.router.navigate([], { queryParams: { tab }, queryParamsHandling: 'merge' });
  }
}
