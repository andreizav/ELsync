import {
  DEFAULT_TENANT_ID,
  INodeExecutionDataSchema,
  workflowNamespace,
  type ExecutionItemMeta,
  type INodeExecutionData,
} from '@elsync/shared';
import { NODE_BW, NODE_RECEIVER, NODE_SOURCE, ROUTINE_ID, RUN_ID } from './fixtures';

/**
 * Батч ExecutionData V3 со всеми видами данных (V3-03): текст, вложенный json, изображение
 * с двумя бинарями, PDF из Google Drive, ссылка, алерт, item второго входного порта (Merge).
 * Каждый item проходит `INodeExecutionDataSchema`.
 */
const ROOT_A = '01937a5e-e000-7000-8000-00000000e000';
const ROOT_B = '01937a5e-e100-7000-8000-00000000e100';
const SHA_A = '9c1185a5c5e9fc54612808977ee8f548b2258d31f3c0e7b8e1c2d3e4f5a6b7c8';
const SHA_B = '4e07408562bedb8b60ce05c1decfe3ad16b72230967de01f640b7e4729b49fce';

function meta(
  itemId: string,
  rootItemId: string,
  lineage: string[],
  kind: ExecutionItemMeta['kind'],
  producer: string,
  nodeKey: string,
): ExecutionItemMeta {
  return {
    itemId,
    itemKey: itemId.replace(/-/g, '').padEnd(64, '0'),
    rootItemId,
    kind,
    origin: {
      tenantId: DEFAULT_TENANT_ID,
      namespace: workflowNamespace(ROUTINE_ID),
      workflowRunId: RUN_ID,
      triggerType: 'drive_changes',
      triggeredAt: '2026-12-01T09:00:00.000Z',
      accountId: 'google:owner@example.com',
    },
    lineage,
    producedBy: { nodeId: producer, nodeKey, nodeVersion: '1.0.0' },
  };
}

const raw: INodeExecutionData[] = [
  {
    json: { text: 'Счёт №482 от 28.11.2026 — 12 400 ₽, оплатить до 05.12.' },
    pairedItem: { item: 0 },
    meta: meta(
      '01937a5e-e001-7000-8000-00000000e001',
      ROOT_A,
      [ROOT_A],
      'text',
      NODE_BW,
      'llm.transform.action',
    ),
  },
  {
    json: {
      invoice: { number: 482, total: 12400, currency: 'RUB', dueAt: '2026-12-05' },
      lines: [
        { sku: 'HOST-1M', qty: 1, price: 9900 },
        { sku: 'BACKUP', qty: 1, price: 2500 },
      ],
      paid: false,
      note: null,
    },
    pairedItem: { item: 0 },
    meta: {
      ...meta(
        '01937a5e-e002-7000-8000-00000000e002',
        ROOT_A,
        [ROOT_A, '01937a5e-e001-7000-8000-00000000e001'],
        'json',
        NODE_BW,
        'llm.transform.action',
      ),
      labels: { model: 'claude-haiku-5-5', confidence: 0.97 },
    },
  },
  {
    json: { width: 4032, height: 3024, grayscale: true },
    binary: {
      data: {
        uri: `file:///var/elsync/artifacts/${RUN_ID}/IMG_0412-bw.jpg`,
        mimeType: 'image/jpeg',
        fileName: 'IMG_0412-bw.jpg',
        sizeBytes: 1_874_221,
        sha256: SHA_A,
      },
      thumbnail: {
        uri: `file:///var/elsync/artifacts/${RUN_ID}/IMG_0412-thumb.webp`,
        mimeType: 'image/webp',
        fileName: 'IMG_0412-thumb.webp',
        sizeBytes: 18_432,
        sha256: SHA_B,
      },
    },
    pairedItem: { item: 1 },
    meta: meta(
      '01937a5e-e003-7000-8000-00000000e003',
      ROOT_B,
      [ROOT_B],
      'image',
      NODE_BW,
      'image.grayscale.action',
    ),
  },
  {
    json: {},
    binary: {
      file0: {
        uri: `file:///var/elsync/artifacts/${RUN_ID}/contract-2026.pdf`,
        mimeType: 'application/pdf',
        fileName: 'contract-2026.pdf',
        sizeBytes: 734_003,
        sha256: SHA_B,
        remote: { provider: 'gdrive', fileId: '1ZxQ-mock-file', parents: ['0B-mock-folder'] },
      },
    },
    pairedItem: { item: 2 },
    meta: meta(
      '01937a5e-e004-7000-8000-00000000e004',
      '01937a5e-e004-7000-8000-00000000e004',
      [],
      'file',
      NODE_SOURCE,
      'gdrive.folder.trigger',
    ),
  },
  {
    json: { url: 'https://example.com/report/2026-11', title: 'Отчёт за ноябрь' },
    pairedItem: { item: 0, input: 1 },
    meta: meta(
      '01937a5e-e005-7000-8000-00000000e005',
      ROOT_A,
      [ROOT_A],
      'link',
      NODE_RECEIVER,
      'flow.merge.action',
    ),
  },
  {
    json: { code: 'IMAGE_DECODE_FAILED', message: 'sharp: неподдерживаемый профиль CMYK' },
    pairedItem: { item: 3 },
    meta: meta(
      '01937a5e-e006-7000-8000-00000000e006',
      ROOT_B,
      [ROOT_B, '01937a5e-e003-7000-8000-00000000e003'],
      'alert',
      NODE_BW,
      'image.grayscale.action',
    ),
  },
];

export const EXECUTION_ITEMS: INodeExecutionData[] = raw.map((item) =>
  INodeExecutionDataSchema.parse(item),
);
