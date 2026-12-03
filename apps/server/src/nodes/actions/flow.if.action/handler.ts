import { FlowIfConfigSchema, splitFlowIf } from '@elsync/shared';
import { ElsyncError } from '../../../common/elsync-error.js';
import type { ActionHandlerV3 } from '../../node-handler.js';

/** If (V3-14): батч входа `main` → `[true[], false[]]`; items проходят без изменений. */
export function createFlowIfHandler(): ActionHandlerV3 {
  return {
    contract: 'v3',
    async execute(input, ctx) {
      const parsed = FlowIfConfigSchema.safeParse(ctx.node.config);
      if (!parsed.success) {
        throw new ElsyncError('ELEMENT_CONFIG_INVALID', 'Некорректные условия If', {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      const [onTrue, onFalse] = splitFlowIf(input[0] ?? [], parsed.data);
      return [onTrue, onFalse];
    },
  };
}
