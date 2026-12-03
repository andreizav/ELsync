import { describe, expect, it } from 'vitest';
import { routineNamespace } from './common.js';
import {
  EXECUTION_DATA_TOO_LARGE,
  ExecutionDataError,
  IBinaryFileRefSchema,
  INLINE_JSON_LIMIT_BYTES,
  INodeExecutionDataSchema,
  NodeOutputSchema,
  fromLegacyPayload,
  isArtifactUriInside,
  itemText,
  packItems,
  toLegacyPayload,
  unpackItems,
  type IBinaryFileRef,
  type INodeExecutionData,
} from './execution-data.js';
import { PipelineDataPayloadSchema, type FileRef, type PipelineDataPayload } from './payload.js';
import { DEFAULT_TENANT_ID, workflowNamespace } from './tenant.js';

const RUN_ID = '01937a5e-8f00-7c3a-9b1e-2d4c6e8f0a1b';
const NODE_ID = '01937a5e-9000-7d4b-8c2f-3e5d7f9a1b2c';
const ROOT_ID = '01937a5e-a000-7000-8000-00000000a000';
const ITEM_ID = '01937a5e-a001-7000-8000-00000000a001';
const ROUTINE_ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
const SHA = 'ab'.repeat(32);

const photo: FileRef = {
  uri: `file:///var/elsync/artifacts/${RUN_ID}/IMG_0412.jpg`,
  mime: 'image/jpeg',
  sizeBytes: 2_481_337,
  sha256: SHA,
  name: 'IMG_0412.jpg',
  remote: { provider: 'gdrive', fileId: '1AbC', parents: ['0Root'] },
};

function legacy(overrides: Partial<PipelineDataPayload>): PipelineDataPayload {
  return PipelineDataPayloadSchema.parse({
    payloadId: ITEM_ID,
    origin: {
      tenantId: 'local',
      namespace: routineNamespace(ROUTINE_ID),
      runId: RUN_ID,
      sourceType: 'cron',
      triggeredAt: '2026-11-29T10:00:00.000Z',
      deviceId: '9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b',
      accountId: 'google:owner@example.com',
    },
    kind: 'json',
    itemKey: 'k'.repeat(64),
    meta: { width: 4032, grayscale: true, camera: 'Pixel' },
    lineage: [ROOT_ID],
    producedBy: { nodeId: NODE_ID, elementKey: 'image.grayscale', elementVersion: '1.0.0' },
    createdAt: '2026-11-29T10:00:03.000Z',
    ...overrides,
  });
}

describe('ExecutionData V3 — схемы', () => {
  const item: INodeExecutionData = {
    json: { text: 'привет' },
    binary: {
      data: {
        uri: 'file:///var/elsync/artifacts/a.png',
        mimeType: 'image/png',
        fileName: 'a.png',
        sizeBytes: 10,
        sha256: SHA,
      },
    },
    pairedItem: { item: 0, input: 1 },
  };

  it('принимает item и NodeOutput [port][item]', () => {
    expect(INodeExecutionDataSchema.parse(item)).toEqual(item);
    expect(NodeOutputSchema.parse([[item], []])).toHaveLength(2);
  });

  it(`json > ${INLINE_JSON_LIMIT_BYTES} байт → ${EXECUTION_DATA_TOO_LARGE}`, () => {
    const big = { text: 'я'.repeat(INLINE_JSON_LIMIT_BYTES / 2) }; // 2 байта на символ
    const result = INodeExecutionDataSchema.safeParse({ json: big });
    expect(result.success).toBe(false);
    const issue = result.error?.issues[0];
    expect(issue?.path).toEqual(['json']);
    expect(issue && 'params' in issue ? issue.params : undefined).toMatchObject({
      code: EXECUTION_DATA_TOO_LARGE,
    });
    expect(INodeExecutionDataSchema.safeParse({ json: { text: 'я'.repeat(1000) } }).success).toBe(
      true,
    );
  });

  it.each([
    'http://example.com/a.png',
    'file://relative/a.png',
    'file:///var/elsync/artifacts/../../etc/passwd',
    'file:///var/elsync/artifacts/%2E%2E/secret',
    'file:///var//double',
    'file:///C:\\win\\a.png',
  ])('отклоняет небезопасную ссылку %s', (uri) => {
    const ref: IBinaryFileRef = {
      uri,
      mimeType: 'image/png',
      fileName: 'a.png',
      sizeBytes: 1,
      sha256: SHA,
    };
    expect(IBinaryFileRefSchema.safeParse(ref).success).toBe(false);
  });

  it('отклоняет имя свойства binary и fileName с путём', () => {
    const ref = item.binary?.['data'];
    expect(INodeExecutionDataSchema.safeParse({ json: {}, binary: { '../x': ref } }).success).toBe(
      false,
    );
    expect(IBinaryFileRefSchema.safeParse({ ...ref, fileName: 'a/b.png' }).success).toBe(false);
  });

  it('isArtifactUriInside: строго внутри ELSYNC_ARTIFACTS_DIR', () => {
    const dir = '/var/elsync/artifacts/';
    expect(isArtifactUriInside('file:///var/elsync/artifacts/run/a.png', dir)).toBe(true);
    expect(isArtifactUriInside('file:///var/elsync/artifacts-evil/a.png', dir)).toBe(false);
    expect(isArtifactUriInside('file:///var/elsync/artifacts/../x', dir)).toBe(false);
    expect(isArtifactUriInside('file:///var/elsync/artifacts/a.png', 'relative')).toBe(false);
  });
});

describe('ExecutionData V3 — хелперы', () => {
  it('packItems/unpackItems — взаимно обратны и проставляют pairedItem', () => {
    const jsons = [{ a: 1 }, { b: 2 }];
    const items = packItems(jsons);
    expect(items.map((i) => i.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
    expect(unpackItems(items)).toEqual(jsons);
  });

  it('itemText: text → url → JSON → пусто', () => {
    expect(itemText({ json: { text: 'abc', url: 'x' } })).toBe('abc');
    expect(itemText({ json: { url: 'https://e.x' } })).toBe('https://e.x');
    expect(itemText({ json: { n: 1 } })).toBe('{"n":1}');
    expect(itemText({ json: {} })).toBe('');
  });

  it('tenant: owner и workflow:<id>', () => {
    expect(DEFAULT_TENANT_ID).toBe('owner');
    const ns: `workflow:${typeof ROUTINE_ID}` = workflowNamespace(ROUTINE_ID);
    expect(ns).toBe(`workflow:${ROUTINE_ID}`);
  });
});

describe('fromLegacyPayload / toLegacyPayload — без потерь', () => {
  const cases: [string, PipelineDataPayload][] = [
    ['text', legacy({ kind: 'text', data: 'распознанный текст' })],
    ['json (объект)', legacy({ kind: 'json', data: { total: 42, tags: ['a'] } })],
    ['json (массив)', legacy({ kind: 'json', data: [{ a: 1 }, { a: 2 }] })],
    [
      'file',
      legacy({ kind: 'file', files: [{ ...photo, mime: 'application/pdf', name: 'a.pdf' }] }),
    ],
    [
      'image + exif + 2 файла',
      legacy({
        kind: 'image',
        data: { exif: { iso: 100 } },
        files: [photo, { ...photo, name: 'b.jpg', remote: undefined }],
      }),
    ],
    ['link', legacy({ kind: 'link', data: { url: 'https://example.com', title: 'Пример' } })],
    [
      'text файлом',
      legacy({ kind: 'text', files: [{ ...photo, mime: 'text/plain', name: 'big.txt' }] }),
    ],
    ['alert (скаляр)', legacy({ kind: 'alert', data: 42 })],
    ['пустые files и meta', legacy({ kind: 'json', data: { x: 1 }, files: [], meta: {} })],
  ];

  it.each(cases)('%s: V2 → V3 → V2 совпадает', (_name, payload) => {
    const item = fromLegacyPayload(payload);
    expect(INodeExecutionDataSchema.parse(item)).toEqual(item);
    expect(toLegacyPayload(item)).toEqual(payload);
  });

  it('раскладывает поля по спецификации §3.2', () => {
    const item = fromLegacyPayload(cases[4]?.[1] ?? legacy({}));
    expect(item.json).toEqual({ exif: { iso: 100 } });
    expect(Object.keys(item.binary ?? {})).toEqual(['file0', 'file1']);
    expect(item.binary?.['file0']).toMatchObject({
      mimeType: 'image/jpeg',
      fileName: 'IMG_0412.jpg',
    });
    expect(item.meta).toMatchObject({
      itemId: ITEM_ID,
      rootItemId: ROOT_ID,
      kind: 'image',
      lineage: [ROOT_ID],
      producedBy: { nodeId: NODE_ID, nodeKey: 'image.grayscale', nodeVersion: '1.0.0' },
      origin: { workflowRunId: RUN_ID, triggerType: 'schedule' },
      labels: { width: 4032 },
    });
    expect(fromLegacyPayload(cases[0]?.[1] ?? legacy({})).json).toEqual({
      text: 'распознанный текст',
    });
  });

  it('item, созданный в V3, превращается в валидный V2 payload', () => {
    const item: INodeExecutionData = {
      json: { text: 'hi' },
      meta: {
        itemId: ITEM_ID,
        itemKey: 'k',
        rootItemId: ITEM_ID,
        kind: 'text',
        origin: {
          tenantId: DEFAULT_TENANT_ID,
          namespace: workflowNamespace(ROUTINE_ID),
          workflowRunId: RUN_ID,
          triggerType: 'webhook',
          triggeredAt: '2026-12-01T09:00:00.000Z',
        },
        lineage: [],
        producedBy: { nodeId: NODE_ID, nodeKey: 'webhook.http.trigger', nodeVersion: '1.0.0' },
      },
    };
    const payload = toLegacyPayload(item, () => '2026-12-01T09:00:01.000Z');
    expect(PipelineDataPayloadSchema.parse(payload)).toMatchObject({
      data: 'hi',
      origin: { sourceType: 'event', tenantId: 'owner' },
      createdAt: '2026-12-01T09:00:01.000Z',
    });
  });

  it('без meta.producedBy — ExecutionDataError', () => {
    expect(() => toLegacyPayload({ json: {} })).toThrow(ExecutionDataError);
  });
});
