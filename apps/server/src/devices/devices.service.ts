import { Injectable } from '@nestjs/common';
import {
  DeviceSchema,
  type CreateDeviceRequest,
  type Device,
  type UpdateDeviceRequest,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Device as DeviceRow, Prisma } from '../generated/prisma/client.js';

@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<Device[]> {
    const rows = await this.prisma.device.findMany({
      where: { tenantId },
      orderBy: [{ createdAt: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toDeviceDto);
  }

  async getById(tenantId: string, id: string): Promise<Device> {
    const row = await this.prisma.device.findFirst({ where: { id, tenantId } });
    if (!row) {
      throw new ElsyncError('DEVICE_NOT_FOUND', 'Устройство не найдено', { id }, { status: 404 });
    }
    return toDeviceDto(row);
  }

  async create(tenantId: string, body: CreateDeviceRequest, actor: AuditActor): Promise<Device> {
    const row = await this.prisma.device.create({
      data: {
        tenantId,
        name: body.name,
        category: body.category,
        subtype: body.subtype ?? null,
        status: body.status,
        capabilities: body.capabilities,
        networkPolicy: body.networkPolicy,
        meta: body.meta as Prisma.InputJsonValue,
      },
    });
    await this.audit.record({
      tenantId,
      actor,
      action: 'device.create',
      target: `device:${row.id}`,
      details: { name: row.name, category: row.category },
    });
    return toDeviceDto(row);
  }

  async update(
    tenantId: string,
    id: string,
    body: UpdateDeviceRequest,
    actor: AuditActor,
  ): Promise<Device> {
    const existing = await this.prisma.device.findFirst({ where: { id, tenantId } });
    if (!existing) {
      throw new ElsyncError('DEVICE_NOT_FOUND', 'Устройство не найдено', { id }, { status: 404 });
    }
    const updated = await this.prisma.device.update({
      where: { id },
      data: {
        ...(body.name !== undefined && { name: body.name }),
        ...(body.category !== undefined && { category: body.category }),
        ...(body.subtype !== undefined && { subtype: body.subtype }),
        ...(body.status !== undefined && { status: body.status }),
        ...(body.capabilities !== undefined && { capabilities: body.capabilities }),
        ...(body.networkPolicy !== undefined && { networkPolicy: body.networkPolicy }),
        ...(body.lastSeenAt !== undefined && {
          lastSeenAt: body.lastSeenAt === null ? null : new Date(body.lastSeenAt),
        }),
        ...(body.meta !== undefined && { meta: body.meta as Prisma.InputJsonValue }),
      },
    });
    await this.audit.record({
      tenantId,
      actor,
      action: 'device.update',
      target: `device:${id}`,
      details: { fields: Object.keys(body) },
    });
    return toDeviceDto(updated);
  }
}

function toDeviceDto(row: DeviceRow): Device {
  return DeviceSchema.parse({
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    category: row.category,
    ...(row.subtype !== null && { subtype: row.subtype }),
    status: row.status,
    capabilities: row.capabilities,
    networkPolicy: row.networkPolicy,
    ...(row.lastSeenAt !== null && { lastSeenAt: row.lastSeenAt.toISOString() }),
    meta: (row.meta ?? {}) as Record<string, unknown>,
  });
}
