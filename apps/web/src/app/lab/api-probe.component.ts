import { HttpClient, HttpErrorResponse, type HttpResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal, type OnInit } from '@angular/core';
import {
  NodeCatalogItemSchema,
  WorkflowDetailSchema,
  WorkflowRunSchema,
  WorkflowSchema,
} from '@elsync/shared';
import { API_PREFIX } from '@elsync/shared/constants';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

/** Результат одного запроса пробы. */
export interface ApiProbeResult {
  method: 'GET';
  path: string;
  /** V3-эндпоинт или V2-алиас (ожидается `Deprecation: true`). */
  alias: boolean;
  status: number;
  deprecated: boolean;
  /** Ответ прошёл Zod-контракт V3 из `@elsync/shared` (у алиасов — `null`). */
  contractOk: boolean | null;
  summary: string;
  preview: string;
}

interface ProbeSpec {
  path: string;
  alias: boolean;
  /** Zod-контракт V3 из `@elsync/shared` (web не зависит от zod напрямую). */
  schema: { safeParse(value: unknown): { success: boolean } } | null;
  summarize: (body: unknown) => string;
}

const count = (body: unknown): string => (Array.isArray(body) ? `${body.length} шт.` : '—');

const PREVIEW_LIMIT = 700;

/**
 * V3-06: «API V3 Probe» — живые ответы новых эндпоинтов (`/workflows`, `/nodes`,
 * `/workflows/:id/runs`) с проверкой Zod-контрактов V3 и алиасов V2 с заголовком `Deprecation`.
 */
@Component({
  selector: 'els-api-probe',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div class="flex flex-col gap-2 text-xs" data-testid="api-probe">
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 hover:border-[var(--el-accent)]"
          data-testid="api-probe-run"
          (click)="run()"
        >
          {{ 'LAB.API_PROBE.RUN' | translate }}
        </button>
        @if (busy()) {
          <span class="text-[var(--el-text-muted)]">{{ 'LAB.API_PROBE.LOADING' | translate }}</span>
        }
      </div>
      <table class="w-full border-collapse">
        <thead class="text-left text-[var(--el-text-muted)]">
          <tr>
            <th class="py-1 pr-3 font-normal">{{ 'LAB.API_PROBE.ENDPOINT' | translate }}</th>
            <th class="py-1 pr-3 font-normal">HTTP</th>
            <th class="py-1 pr-3 font-normal">Deprecation</th>
            <th class="py-1 pr-3 font-normal">{{ 'LAB.API_PROBE.CONTRACT' | translate }}</th>
            <th class="py-1 font-normal">{{ 'LAB.API_PROBE.SUMMARY' | translate }}</th>
          </tr>
        </thead>
        <tbody>
          @for (r of results(); track r.path) {
            <tr
              class="border-t border-[var(--el-border)] align-top"
              data-testid="api-probe-row"
              [attr.data-path]="r.path"
            >
              <td class="py-1 pr-3 font-mono">
                <span class="text-[var(--el-text-muted)]">{{ r.method }}</span> {{ r.path }}
                @if (r.alias) {
                  <span class="ml-1 rounded-full border border-[var(--el-border)] px-1.5">
                    {{ 'LAB.API_PROBE.ALIAS' | translate }}
                  </span>
                }
              </td>
              <td
                class="py-1 pr-3 font-mono"
                [class.text-[var(--el-danger)]]="r.status === 0 || r.status >= 400"
              >
                {{ r.status || '—' }}
              </td>
              <td class="py-1 pr-3" data-testid="api-probe-deprecation">
                {{ r.deprecated ? 'true' : '—' }}
              </td>
              <td class="py-1 pr-3" data-testid="api-probe-contract">
                @switch (r.contractOk) {
                  @case (true) {
                    <span class="text-[var(--el-success)]">V3 ✓</span>
                  }
                  @case (false) {
                    <span class="text-[var(--el-danger)]">✗</span>
                  }
                  @default {
                    <span class="text-[var(--el-text-muted)]">V2</span>
                  }
                }
              </td>
              <td class="py-1">
                <div>{{ r.summary }}</div>
                <pre
                  class="mt-1 max-h-32 overflow-auto rounded-[var(--el-radius)] bg-[var(--el-bg-canvas)] p-1.5 text-[10px] leading-snug text-[var(--el-text-muted)]"
                  >{{ r.preview }}</pre>
              </td>
            </tr>
          } @empty {
            <tr>
              <td colspan="5" class="py-2 text-[var(--el-text-muted)]">
                {{ 'LAB.API_PROBE.EMPTY' | translate }}
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class ApiProbeComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly results = signal<ApiProbeResult[]>([]);
  readonly busy = signal(false);

  ngOnInit(): void {
    void this.run();
  }

  async run(): Promise<void> {
    this.busy.set(true);
    try {
      const list = await this.probe({
        path: '/workflows',
        alias: false,
        schema: WorkflowSchema.array(),
        summarize: count,
      });
      const results = [list.result];
      const firstId = Array.isArray(list.body)
        ? (list.body[0] as { id?: unknown } | undefined)?.id
        : undefined;
      const specs: ProbeSpec[] = [];
      if (typeof firstId === 'string') {
        specs.push(
          {
            path: `/workflows/${firstId}`,
            alias: false,
            schema: WorkflowDetailSchema,
            summarize: (body) => {
              const graph = (
                body as {
                  draftVersion?: {
                    graph?: { schemaVersion?: number; nodes?: { nodeType: string }[] };
                  } | null;
                }
              )?.draftVersion?.graph;
              return graph
                ? `graph v${graph.schemaVersion ?? '?'}: ${(graph.nodes ?? []).map((n) => n.nodeType).join(' → ')}`
                : '—';
            },
          },
          {
            path: `/workflows/${firstId}/runs`,
            alias: false,
            schema: WorkflowRunSchema.array(),
            summarize: count,
          },
          {
            path: `/routines/${firstId}`,
            alias: true,
            schema: null,
            summarize: () => 'V2 RoutineDetail',
          },
        );
      }
      specs.push(
        {
          path: '/nodes',
          alias: false,
          schema: NodeCatalogItemSchema.array(),
          summarize: (body) =>
            Array.isArray(body)
              ? body
                  .map((n) => (n as { manifest?: { key?: string } }).manifest?.key ?? '?')
                  .join(', ')
              : '—',
        },
        { path: '/elements', alias: true, schema: null, summarize: count },
      );
      for (const spec of specs) {
        results.push((await this.probe(spec)).result);
      }
      this.results.set(results);
    } finally {
      this.busy.set(false);
    }
  }

  private async probe(spec: ProbeSpec): Promise<{ result: ApiProbeResult; body: unknown }> {
    let response: HttpResponse<unknown> | HttpErrorResponse;
    try {
      response = await firstValueFrom(
        this.http.get<unknown>(`/${API_PREFIX}${spec.path}`, { observe: 'response' }),
      );
    } catch (error) {
      if (!(error instanceof HttpErrorResponse)) throw error;
      response = error;
    }
    const body = response instanceof HttpErrorResponse ? response.error : response.body;
    const ok = response.status >= 200 && response.status < 300;
    const text = JSON.stringify(body, null, 1) ?? '';
    return {
      body,
      result: {
        method: 'GET',
        path: spec.path,
        alias: spec.alias,
        status: response.status,
        deprecated: response.headers.get('Deprecation') === 'true',
        contractOk:
          spec.schema && ok ? spec.schema.safeParse(body).success : spec.schema ? false : null,
        summary: ok ? spec.summarize(body) : '—',
        preview: text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}…` : text,
      },
    };
  }
}
