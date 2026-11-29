import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';
import { AgentJobFeedComponent } from './agent-job-feed.component';
import { AgentJobSession } from './agent-job.session';
import { JobPublishPanelComponent } from './job-publish-panel.component';

/**
 * Экран агентской задачи без холста: «+ Добавить элемент» (`CREATE_ELEMENT`), «Добавить
 * настройку» (`ADD_SETTING`), «Создание файлов» Чата (`CHAT_FILE_WRITE`). Поток тот же:
 * worktree → карточки → гейты → «Опубликовать» (§14.4, §14.5).
 */
@Component({
  selector: 'els-agent-job-page',
  imports: [TranslatePipe, RouterLink, AgentJobFeedComponent, JobPublishPanelComponent],
  providers: [AgentJobSession],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full flex-col gap-3 overflow-hidden bg-[var(--el-bg-canvas)] p-4 text-[var(--el-text)]"
    >
      @if (session.job(); as job) {
        <header class="flex flex-wrap items-center gap-2 border-b border-[var(--el-border)] pb-3">
          <h1 class="text-base font-semibold">{{ 'JOB.KIND.' + job.kind | translate }}</h1>
          <span
            class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[11px]"
            data-testid="job-status"
          >
            {{ 'JOB.STATUS.' + job.status | translate }}
          </span>
          @if (job.kind === 'ADD_SETTING' && job.status === 'PUBLISHED') {
            <a
              routerLink="/settings"
              [queryParams]="{ tab: 'additional' }"
              class="text-xs text-[var(--el-accent)] underline"
            >
              {{ 'JOB.OPEN_ADDITIONAL_SETTINGS' | translate }}
            </a>
          }
        </header>
        <p class="whitespace-pre-wrap text-xs text-[var(--el-text-muted)]">{{ job.prompt.text }}</p>
        <div class="min-h-0 flex-1">
          <els-agent-job-feed />
        </div>
        @if (
          job.status === 'READY_FOR_REVIEW' ||
          job.status === 'PUBLISHING' ||
          job.status === 'PUBLISHED'
        ) {
          <els-job-publish-panel />
        }
      } @else if (session.error(); as message) {
        <p class="text-sm text-[var(--el-danger)]" role="alert">{{ message }}</p>
      } @else {
        <p class="text-xs text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</p>
      }
    </section>
  `,
})
export class AgentJobPageComponent {
  readonly session = inject(AgentJobSession);
  private readonly jobId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id'))));

  constructor() {
    effect(() => {
      const id = this.jobId();
      if (id) void this.session.open(id);
    });
  }
}
