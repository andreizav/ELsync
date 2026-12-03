import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { apiErrorMessage } from './api-error';
import { ShellStoreService } from './shell-store.service';

/**
 * V3-11b: экспорт сценария в файл `<slug>.elsync.json` — общий для меню «⋯» редактора сценария
 * и контекстного меню дерева (раньше — кнопка «Экспорт» в шапке).
 */
@Injectable({ providedIn: 'root' })
export class WorkflowExportService {
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);
  private readonly doc = inject(DOCUMENT);

  async exportToFile(workflowId: string): Promise<void> {
    try {
      const bundle = await this.store.exportWorkflowBundle(workflowId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = this.doc.createElement('a');
      anchor.href = url;
      anchor.download = `${bundle.workflow.slug}.elsync.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      this.store.notify(this.translate.instant('COMMON.EXPORT_SUCCESS'));
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }
}
