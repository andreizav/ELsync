import { describe, expect, it } from 'vitest';
import type { UserInputRequest as UserInputRequestRow } from '../generated/prisma/client.js';
import { toUserInputRequestDto } from '../mcp/user-input-requests.service.js';
import {
  ALLOWLIST_CONFIRM_OPTIONS,
  ALLOWLIST_CONFIRM_TITLE,
  buildAllowlistConfirmBody,
  extractAllowlistPathsFromBody,
} from './allowlist-confirm.js';

describe('allowlist-confirm & toUserInputRequestDto', () => {
  it('формирует и разбирает список путей в теле CONFIRM-карточки', () => {
    const paths = ['apps/server/src/x.ts', 'apps/web/src/y.ts'];
    const body = buildAllowlistConfirmBody(paths);
    expect(extractAllowlistPathsFromBody(body)).toEqual(paths);
    expect(extractAllowlistPathsFromBody('Обычный текст CONFIRM')).toBeNull();
  });

  it('toUserInputRequestDto отдает options массивом {id,label} и заполняет details для allowlist CONFIRM', () => {
    const row: UserInputRequestRow = {
      id: '01937a5e-0001-7000-8000-000000000001',
      tenantId: 'local',
      jobId: '01937a5e-0002-7000-8000-000000000002',
      kind: 'CONFIRM',
      title: ALLOWLIST_CONFIRM_TITLE,
      body: buildAllowlistConfirmBody(['b.ts', 'a.ts']),
      options: [...ALLOWLIST_CONFIRM_OPTIONS],
      settingKey: null,
      qrPayload: null,
      status: 'PENDING',
      answer: null,
      expiresAt: null,
      createdAt: new Date('2026-11-29T10:00:00.000Z'),
      answeredAt: null,
    };

    const dto = toUserInputRequestDto(row);
    expect(dto.options).toEqual([
      { id: 'confirm', label: 'Подтвердить' },
      { id: 'reject', label: 'Отклонить' },
    ]);
    expect(dto.details).toEqual({
      pathsKey: 'a.ts,b.ts',
      paths: ['b.ts', 'a.ts'],
    });
  });
});
