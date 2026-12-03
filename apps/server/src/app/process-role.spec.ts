import { describe, expect, it } from 'vitest';
import { ElsyncError } from '../common/elsync-error.js';
import {
  isMainRole,
  isPreviewProcess,
  isWorkerRole,
  redisKeyPrefix,
  resolveProcessRole,
} from './process-role.js';
import { consumedQueues } from './queue-topology.js';

describe('resolveProcessRole (V3-12)', () => {
  it('по умолчанию all', () => {
    expect(resolveProcessRole({})).toBe('all');
    expect(resolveProcessRole({ ELSYNC_PROCESS_ROLE: '  ' })).toBe('all');
  });

  it('читает main/worker без учёта регистра и пробелов', () => {
    expect(resolveProcessRole({ ELSYNC_PROCESS_ROLE: 'main' })).toBe('main');
    expect(resolveProcessRole({ ELSYNC_PROCESS_ROLE: ' Worker ' })).toBe('worker');
  });

  it('неизвестная роль — INVALID_PROCESS_ROLE (fail fast)', () => {
    expect(() => resolveProcessRole({ ELSYNC_PROCESS_ROLE: 'scheduler' })).toThrow(ElsyncError);
    try {
      resolveProcessRole({ ELSYNC_PROCESS_ROLE: 'scheduler' });
    } catch (error) {
      expect((error as ElsyncError).code).toBe('INVALID_PROCESS_ROLE');
    }
  });

  it('main не исполняет узлы, worker не поднимает HTTP; all — обе роли', () => {
    expect([isMainRole('main'), isWorkerRole('main')]).toEqual([true, false]);
    expect([isMainRole('worker'), isWorkerRole('worker')]).toEqual([false, true]);
    expect([isMainRole('all'), isWorkerRole('all')]).toEqual([true, true]);
  });

  it('очереди по ролям: workflow_runs у worker, agent_worktree у main', () => {
    expect(consumedQueues('worker')).toEqual([
      'workflow_runs',
      'chat_realtime',
      'ingestion_pipeline',
      'rag_compaction',
    ]);
    expect(consumedQueues('main')).toEqual(['agent_worktree']);
    expect(consumedQueues('all')).toHaveLength(5);
  });

  it('превью и префикс ключей', () => {
    expect(isPreviewProcess({ ELSYNC_MODE: 'preview' })).toBe(true);
    expect(isPreviewProcess({})).toBe(false);
    expect(redisKeyPrefix({})).toBe('elsync');
    expect(redisKeyPrefix({ BULLMQ_PREFIX: 'elsync_it' })).toBe('elsync_it');
  });
});
