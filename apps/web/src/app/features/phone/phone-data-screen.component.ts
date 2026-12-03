import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import type { ConsoleDataSource, INodeExecutionData } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';
import { ExecutionDataViewerComponent } from '../../shared/execution-data-viewer/execution-data-viewer.component';

/**
 * Экран данных в пульте (V3-11a): снапшот шага запуска или inline-батч (ответ Action/MCP)
 * в общем просмотрщике `INodeExecutionData[]`.
 */
@Component({
  selector: 'els-phone-data-screen',
  imports: [TranslatePipe, ExecutionDataViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex h-full flex-col overflow-y-auto px-4 pb-4 text-xs"
      data-testid="phone-data-screen"
    >
      <h2 class="pb-3 pt-1 text-base font-semibold text-[var(--el-text)]">{{ title() }}</h2>
      @if (error(); as message) {
        <p class="text-[var(--el-danger)]" role="alert">{{ message }}</p>
      } @else if (items(); as list) {
        <els-execution-data-viewer [items]="list" />
      } @else {
        <p class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</p>
      }
    </div>
  `,
})
export class PhoneDataScreenComponent {
  private readonly api = inject(ApiService);

  readonly title = input.required<string>();
  readonly source = input.required<ConsoleDataSource>();

  readonly items = signal<INodeExecutionData[] | null>(null);
  readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      void this.load(this.source());
    });
  }

  private async load(source: ConsoleDataSource): Promise<void> {
    this.error.set(null);
    if (source.type === 'items') {
      this.items.set(source.items);
      return;
    }
    this.items.set(null);
    try {
      const view = await this.api.getRunSnapshot(source.workflowRunId, source.snapshotId);
      if (this.source() === source) this.items.set(view.items);
    } catch (error) {
      this.error.set(apiErrorMessage(error));
    }
  }
}
