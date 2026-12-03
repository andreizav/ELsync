import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentLogService } from './agent-log.service.js';

const JOB_A = '01937a5e-0000-7000-8000-0000000000a1';
const JOB_B = '01937a5e-0000-7000-8000-0000000000b2';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('AgentLogService (V3-19: дисковые логи и ротация по TTL)', () => {
  let tempDir: string;
  let prevLogsDir: string | undefined;
  let prevTtl: string | undefined;
  let svc: AgentLogService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'elsync-agent-log-test-'));
    prevLogsDir = process.env['ELSYNC_LOGS_DIR'];
    prevTtl = process.env['ELSYNC_LOG_TTL_DAYS'];
    process.env['ELSYNC_LOGS_DIR'] = tempDir;
    process.env['ELSYNC_LOG_TTL_DAYS'] = '7';
    svc = new AgentLogService();
  });

  afterEach(async () => {
    await svc.onModuleDestroy();
    if (prevLogsDir === undefined) delete process.env['ELSYNC_LOGS_DIR'];
    else process.env['ELSYNC_LOGS_DIR'] = prevLogsDir;
    if (prevTtl === undefined) delete process.env['ELSYNC_LOG_TTL_DAYS'];
    else process.env['ELSYNC_LOG_TTL_DAYS'] = prevTtl;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('пишет лог на диск с очисткой секретов и читает хвост по file://', async () => {
    await svc.append(JOB_A, 'step 1 ANTHROPIC_API_KEY=sk-ant-api03-secretvalue1234567890');
    await svc.append(JOB_A, 'step 2 ok');
    await svc.close(JOB_A);

    const uri = svc.uriFor(JOB_A);
    expect(uri.startsWith('file://')).toBe(true);

    const tail = await svc.tail(uri);
    expect(tail.available).toBe(true);
    expect(tail.truncated).toBe(false);
    expect(tail.text).toContain('step 1');
    expect(tail.text).toContain('step 2 ok');
    expect(tail.text).not.toContain('sk-ant-api03-secretvalue1234567890');
  });

  it('отклоняет чтение file:// вне каталога agent-jobs', async () => {
    const outside = path.join(tempDir, 'secret.txt');
    await writeFile(outside, 'top-secret', 'utf8');
    const tail = await svc.tail(pathToFileURL(outside).href);
    expect(tail).toEqual({ available: false, text: '', truncated: false, sizeBytes: 0 });
  });

  it('ротирует просроченные логи по TTL, не трогая свежие и открытые потоки', async () => {
    await svc.append(JOB_A, 'expired job log');
    await svc.close(JOB_A);

    await svc.append(JOB_B, 'fresh job log');
    await svc.close(JOB_B);

    const expiredPath = path.join(svc.logsDir, `${JOB_A}.log`);
    const past = new Date(Date.now() - 9 * DAY_MS);
    await utimes(expiredPath, past, past);

    const removed = await svc.rotate(Date.now());
    expect(removed).toBe(1);

    await expect(stat(expiredPath)).rejects.toThrow();
    const freshTail = await svc.tail(svc.uriFor(JOB_B));
    expect(freshTail.available).toBe(true);
    expect(freshTail.text).toContain('fresh job log');
  });
});
