import { Injectable, inject } from '@angular/core';
import type { Workflow, WorkflowImportResponse, WorkflowRun } from '@elsync/shared';
import { TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';
import { ShellStoreService } from '../../core/shell-store.service';

/**
 * Быстрые действия над сценарием из ленты пульта и его графа (V3-10): ▶ запуск, `enabled`,
 * ⧉ клонирование. Одна реализация для карточки и выдвижного графа; ошибки — тостом, не молча.
 */
@Injectable({ providedIn: 'root' })
export class WorkflowActionsService {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);

  async run(workflowId: string): Promise<WorkflowRun | null> {
    return this.guard(async () => {
      const run = await this.api.startWorkflowRun(workflowId);
      this.store.notify(this.translate.instant('WORKFLOW_CARD.RUN_STARTED'));
      return run;
    });
  }

  async setEnabled(workflowId: string, enabled: boolean): Promise<Workflow | null> {
    return this.guard(async () => {
      const workflow = await this.api.updateWorkflow(workflowId, { enabled });
      void this.store.refreshTree();
      return workflow;
    });
  }

  async clone(workflowId: string): Promise<WorkflowImportResponse | null> {
    return this.guard(async () => {
      const res = await this.api.cloneWorkflow(workflowId);
      void this.store.refreshTree();
      this.store.notify(
        this.translate.instant('WORKFLOW_CARD.CLONED', { name: res.workflow.name }),
      );
      return res;
    });
  }

  private async guard<T>(action: () => Promise<T>): Promise<T | null> {
    try {
      return await action();
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
      return null;
    }
  }
}
