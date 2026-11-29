import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { ExperienceKind, ExperienceSearchHit } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';

/** Блок «Похожий опыт» из Qdrant (`elsync_experience_v1`, §14.3, §18) в мастере и «+ Добавить элемент». */
@Component({
  selector: 'els-similar-experience',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (query().trim().length >= 3) {
      <section
        class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2 text-xs"
        data-testid="similar-experience"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-[var(--el-text-muted)]">
            {{ 'EXPERIENCE.TITLE' | translate }}
          </span>
          @if (loading()) {
            <span class="text-[11px] text-[var(--el-text-muted)]">
              {{ 'COMMON.LOADING' | translate }}
            </span>
          }
        </div>

        @if (!loading() && hits().length === 0) {
          <p class="mt-1 text-[11px] text-[var(--el-text-muted)]">
            {{ 'EXPERIENCE.EMPTY' | translate }}
          </p>
        }

        @if (hits().length > 0) {
          <ul class="mt-1.5 flex max-h-36 flex-col gap-1.5 overflow-y-auto" role="list">
            @for (hit of hits(); track hit.id) {
              <li
                class="flex items-start justify-between gap-2 rounded border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-1.5"
                data-testid="experience-hit"
              >
                <div class="min-w-0 flex-1">
                  <div class="truncate font-semibold text-[var(--el-text)]">
                    {{ hit.payload.title }}
                  </div>
                  @if (hit.payload.graph_summary; as summary) {
                    <div class="truncate font-mono text-[10px] text-[var(--el-text-muted)]">
                      {{ summary }}
                    </div>
                  }
                  <p class="line-clamp-2 text-[11px] text-[var(--el-text-muted)]">
                    {{ hit.payload.text }}
                  </p>
                </div>
                <button
                  type="button"
                  class="els-btn shrink-0"
                  data-testid="experience-apply"
                  (click)="apply.emit(hit.payload.text)"
                >
                  {{ 'EXPERIENCE.APPLY' | translate }}
                </button>
              </li>
            }
          </ul>
        }
      </section>
    }
  `,
})
export class SimilarExperienceComponent {
  private readonly api = inject(ApiService);

  readonly query = input<string>('');
  readonly kinds = input<ExperienceKind[] | undefined>(undefined);
  readonly apply = output<string>();

  readonly hits = signal<ExperienceSearchHit[]>([]);
  readonly loading = signal(false);

  private seq = 0;

  constructor() {
    effect((onCleanup) => {
      const q = this.query().trim();
      const kinds = this.kinds();
      if (q.length < 3) {
        this.hits.set([]);
        this.loading.set(false);
        return;
      }

      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.loading.set(true);
        void this.api
          .searchExperience({ query: q, ...(kinds && { kinds }), limit: 4 })
          .then((res) => {
            if (this.seq === id) this.hits.set(res.hits);
          })
          .catch(() => {
            if (this.seq === id) this.hits.set([]);
          })
          .finally(() => {
            if (this.seq === id) this.loading.set(false);
          });
      }, 250);

      onCleanup(() => clearTimeout(timer));
    });
  }
}
