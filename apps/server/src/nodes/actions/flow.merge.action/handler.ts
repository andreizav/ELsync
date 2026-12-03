import { FlowMergeConfigSchema, mergeFlowInputs } from '@elsync/shared';
import { ElsyncError } from '../../../common/elsync-error.js';
import type { ActionHandlerV3 } from '../../node-handler.js';

/**
 * Merge (V3-14): входы `[port][item]` одного root item → `[main[]]`. Раннер вызывает узел,
 * когда активна хотя бы одна входящая ветка (обе неактивны — шаг `BRANCH_INACTIVE`).
 */
export function createFlowMergeHandler(): ActionHandlerV3 {
  return {
    contract: 'v3',
    async execute(input, ctx) {
      const parsed = FlowMergeConfigSchema.safeParse(ctx.node.config ?? {});
      if (!parsed.success) {
        throw new ElsyncError('ELEMENT_CONFIG_INVALID', 'Некорректный режим Merge', {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      return [mergeFlowInputs(input, parsed.data)];
    },
  };
}
