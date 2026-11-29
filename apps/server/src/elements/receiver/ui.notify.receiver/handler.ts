import type { NodeInput } from '@elsync/shared';
import type { ElementContext, ReceiverHandler } from '../../element-handler.js';

export interface UiNotifyReceiverConfig {
  title?: string;
}

export function createUiNotifyReceiverHandler(): ReceiverHandler {
  return {
    async deliver(
      input: NodeInput,
      ctx: ElementContext,
    ): Promise<{ deliveredRef?: string; meta?: Record<string, string> }> {
      const cfg = (ctx.node.config ?? {}) as UiNotifyReceiverConfig;
      const title = cfg.title ?? input.current.itemKey;
      ctx.log.info(`Уведомление UI: ${title}`, {
        itemKey: input.current.itemKey,
        kind: input.current.kind,
      });
      return {
        deliveredRef: `ui:notify:${input.current.payloadId}`,
        meta: {
          title,
          itemKey: input.current.itemKey,
          kind: input.current.kind,
        },
      };
    },
  };
}
