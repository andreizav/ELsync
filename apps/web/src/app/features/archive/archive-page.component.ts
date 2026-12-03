import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

/**
 * «Архив и Память» (§16.1) — лёгкая заглушка V3-09: лента сырых записей (Tier 2 RawArchive)
 * и досье контактов появятся в Фазе 3 (V3-23 … V3-25).
 */
@Component({
  selector: 'els-archive-page',
  imports: [RouterLink, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full items-center justify-center overflow-y-auto bg-[var(--el-bg-canvas)] p-6 text-[var(--el-text)]"
      data-testid="archive-page"
    >
      <div
        class="flex max-w-lg flex-col gap-3 rounded-[var(--el-radius)] border border-dashed border-[var(--el-border)] bg-[var(--el-bg-surface)] p-6"
      >
        <h1 class="text-base font-semibold">
          <span aria-hidden="true">🗄</span> {{ 'ARCHIVE.TITLE' | translate }}
        </h1>
        <p class="text-xs leading-relaxed text-[var(--el-text-muted)]">
          {{ 'ARCHIVE.STUB' | translate }}
        </p>
        <ul class="list-disc pl-5 text-xs leading-relaxed text-[var(--el-text-muted)]">
          <li>{{ 'ARCHIVE.TIER_RAW' | translate }}</li>
          <li>{{ 'ARCHIVE.TIER_DOSSIER' | translate }}</li>
          <li>{{ 'ARCHIVE.TIER_RAG' | translate }}</li>
        </ul>
        <a
          routerLink="/"
          class="self-start rounded-[var(--el-radius)] border border-[var(--el-border)] px-2.5 py-1 text-xs text-[var(--el-text)] no-underline hover:border-[var(--el-accent)]"
        >
          {{ 'ARCHIVE.BACK' | translate }}
        </a>
      </div>
    </section>
  `,
})
export class ArchivePageComponent {}
