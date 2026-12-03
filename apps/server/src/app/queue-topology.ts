import type { ProcessRole } from '@elsync/shared';

/**
 * Очереди BullMQ Queue Mode (§2.1, V3-12) и роль-потребитель. `workflow_runs` исполняет
 * `worker`, `chat_realtime` — тоже `worker` (V3-18); `ingestion_pipeline` (V3-22) и `rag_compaction` (V3-24)
 * зарезервированы за `worker` и получат потребителей в своих тикетах; `agent_worktree`
 * (сейчас очередь `agent-jobs`) остаётся в `main`.
 */
export const QUEUE_TOPOLOGY = [
  { queue: 'workflow_runs', consumer: 'worker', implemented: true },
  { queue: 'chat_realtime', consumer: 'worker', implemented: true },
  { queue: 'ingestion_pipeline', consumer: 'worker', implemented: false },
  { queue: 'rag_compaction', consumer: 'worker', implemented: false },
  { queue: 'agent_worktree', consumer: 'main', implemented: true },
] as const satisfies readonly {
  queue: string;
  consumer: Exclude<ProcessRole, 'all'>;
  implemented: boolean;
}[];

export type QueueName = (typeof QUEUE_TOPOLOGY)[number]['queue'];

/** Очереди, которые процесс роли `role` потребляет (`all` — все). */
export function consumedQueues(role: ProcessRole): QueueName[] {
  return QUEUE_TOPOLOGY.filter((q) => role === 'all' || q.consumer === role).map((q) => q.queue);
}
