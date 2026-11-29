import { describe, expect, it } from 'vitest';
import {
  CreateDeviceRequestSchema,
  FsBrowseQuerySchema,
  FsBrowseResponseSchema,
  UpdateDeviceRequestSchema,
} from './device.js';

describe('Device & FsBrowse schemas (T05)', () => {
  it('валидирует Create/UpdateDeviceRequest', () => {
    const created = CreateDeviceRequestSchema.parse({
      name: '  Intel NUC  ',
      category: 'SERVER',
    });
    expect(created).toEqual({
      name: 'Intel NUC',
      category: 'SERVER',
      status: 'UNKNOWN',
      capabilities: [],
      networkPolicy: 'LOCAL',
      meta: {},
    });
    expect(UpdateDeviceRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateDeviceRequestSchema.safeParse({ status: 'ONLINE' }).success).toBe(true);
  });

  it('валидирует FsBrowseQuery и FsBrowseResponse', () => {
    expect(FsBrowseQuerySchema.safeParse({ path: '/srv/elsync/files' }).success).toBe(true);
    const res = FsBrowseResponseSchema.parse({
      deviceId: '00000000-0000-4000-8000-000000000002',
      currentPath: '/srv/elsync/files',
      parentPath: null,
      roots: ['/srv/elsync/files'],
      entries: [{ name: 'photos', path: '/srv/elsync/files/photos', kind: 'directory' }],
    });
    expect(res.entries).toHaveLength(1);
  });
});
