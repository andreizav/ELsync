import { randomUUID } from 'node:crypto';
import type { PipelineDataPayload } from '@elsync/shared';
import type { SourceHandler } from '../../node-handler.js';

/** Один item `{ firedAt }` на запуск (cron или ручной). */
export function createScheduleCronTriggerHandler(
  now: () => Date = () => new Date(),
): SourceHandler {
  return {
    async countHint() {
      return 1;
    },
    async *enumerate(ctx) {
      const firedAt = now().toISOString();
      const payload: PipelineDataPayload = {
        payloadId: randomUUID(),
        origin: ctx.origin,
        kind: 'json',
        itemKey: `cron:${ctx.origin.runId}`,
        data: { firedAt },
        meta: {},
        lineage: [],
        producedBy: {
          nodeId: ctx.node.id,
          elementKey: 'schedule.cron.trigger',
          elementVersion: '1.0.0',
        },
        createdAt: firedAt,
      };
      yield payload;
    },
  };
}
