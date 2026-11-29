import { describe, expect, it } from 'vitest';
import { routineNamespace } from './common.js';
import { OriginContextSchema, type OriginContext } from './origin.js';
import {
  ContextModeSchema,
  FileRefSchema,
  MAX_INLINE_DATA_BYTES,
  NodeInputSchema,
  PayloadKindSchema,
  PipelineDataPayloadSchema,
  utf8ByteLength,
  type FileRef,
  type PipelineDataPayload,
} from './payload.js';

const ROUTINE_ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
const RUN_ID = '01937a5e-8f00-7c3a-9b1e-2d4c6e8f0a1b';
const NODE_ID = '01937a5e-9000-7d4b-8c2f-3e5d7f9a1b2c';

const origin: OriginContext = {
  tenantId: 'local',
  namespace: routineNamespace(ROUTINE_ID),
  runId: RUN_ID,
  sourceType: 'drive_changes',
  triggeredAt: '2026-11-29T10:00:00.000Z',
  deviceId: '9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b',
  accountId: 'google:owner@example.com',
};

const photo: FileRef = {
  uri: `file:///var/elsync/artifacts/${RUN_ID}/p1/photo.jpg`,
  mime: 'image/jpeg',
  sizeBytes: 2_345_678,
  sha256: 'a'.repeat(64),
  name: 'photo.jpg',
  remote: { provider: 'gdrive', fileId: '1AbC', parents: ['0Folder'] },
};

function payload(overrides: Partial<PipelineDataPayload> = {}): PipelineDataPayload {
  return {
    payloadId: '01937a5e-a000-7e5c-9d3a-4f6e8a0b2c3d',
    origin,
    kind: 'text',
    itemKey: 'gdrive:1AbC',
    data: 'привет',
    meta: { pages: 3, ocr: false, lang: 'ru' },
    lineage: [],
    producedBy: { nodeId: NODE_ID, elementKey: 'llm.transform', elementVersion: '1.0.0' },
    createdAt: '2026-11-29T10:00:01.000Z',
    ...overrides,
  };
}

function issues(input: unknown): string[] {
  const result = PipelineDataPayloadSchema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('OriginContextSchema', () => {
  it('принимает полный контекст и namespace по умолчанию', () => {
    expect(OriginContextSchema.parse(origin)).toEqual(origin);
    expect(origin.namespace).toBe(`routine:${ROUTINE_ID}`);
  });

  it.each([
    ['без tenantId', { ...origin, tenantId: undefined }],
    ['пустой tenantId', { ...origin, tenantId: '' }],
    ['без namespace', { ...origin, namespace: undefined }],
    ['без runId', { ...origin, runId: undefined }],
    ['runId не UUID', { ...origin, runId: 'run-1' }],
    ['неизвестный sourceType', { ...origin, sourceType: 'webhook' }],
    ['triggeredAt не ISO', { ...origin, triggeredAt: '29.11.2026' }],
    ['accountId без провайдера', { ...origin, accountId: 'owner@example.com' }],
    ['лишнее поле', { ...origin, secret: 'x' }],
  ])('отклоняет: %s', (_name, input) => {
    expect(OriginContextSchema.safeParse(input).success).toBe(false);
  });
});

describe('PayloadKindSchema / ContextModeSchema', () => {
  it('содержат ровно значения §3.1', () => {
    expect(PayloadKindSchema.options).toEqual([
      'text',
      'file',
      'image',
      'audio',
      'video',
      'link',
      'json',
      'alert',
    ]);
    expect(ContextModeSchema.options).toEqual(['result_only', 'full_history']);
  });

  it.each(['binary', 'TEXT', ''])('PayloadKind отклоняет %j', (kind) => {
    expect(PayloadKindSchema.safeParse(kind).success).toBe(false);
  });

  it.each(['history', 'FULL_HISTORY', 'none'])('ContextMode отклоняет %j', (mode) => {
    expect(ContextModeSchema.safeParse(mode).success).toBe(false);
  });
});

describe('FileRefSchema', () => {
  it('принимает ссылку file:// на артефакт', () => {
    expect(FileRefSchema.parse(photo)).toEqual(photo);
  });

  it.each([
    ['http-ссылка', { ...photo, uri: 'https://drive.google.com/x' }],
    ['относительный file:', { ...photo, uri: 'file://photo.jpg' }],
    ['sha256 не hex', { ...photo, sha256: 'Z'.repeat(64) }],
    ['отрицательный размер', { ...photo, sizeBytes: -1 }],
    ['дробный размер', { ...photo, sizeBytes: 1.5 }],
    ['имя с путём', { ...photo, name: '../etc/passwd' }],
    ['MIME без подтипа', { ...photo, mime: 'image' }],
    ['чужой remote.provider', { ...photo, remote: { provider: 's3', fileId: 'x' } }],
  ])('отклоняет: %s', (_name, input) => {
    expect(FileRefSchema.safeParse(input).success).toBe(false);
  });
});

describe('PipelineDataPayloadSchema', () => {
  it.each<[string, Partial<PipelineDataPayload>]>([
    ['text со строкой', { kind: 'text', data: 'текст' }],
    [
      'text тяжёлый — файлом',
      { kind: 'text', data: undefined, files: [{ ...photo, mime: 'text/plain', name: 'a.txt' }] },
    ],
    ['json с объектом', { kind: 'json', data: { a: 1, b: [true, null] } }],
    ['json с массивом', { kind: 'json', data: [1, 2, 3] }],
    ['link', { kind: 'link', data: { url: 'https://example.com', title: 'Пример' } }],
    ['image с файлом', { kind: 'image', data: undefined, files: [photo] }],
    [
      'audio с файлом и лёгкой data',
      {
        kind: 'audio',
        data: { durationSec: 3 },
        files: [{ ...photo, mime: 'audio/ogg', name: 'a.ogg' }],
      },
    ],
    ['alert с любым JSON', { kind: 'alert', data: { reason: 'quota' } }],
    ['с lineage предков', { lineage: ['01937a5e-b000-7f6d-8e4b-5a7f9b1c3d4e'] }],
  ])('принимает: %s', (_name, overrides) => {
    expect(issues(payload(overrides))).toEqual([]);
  });

  it('пропущенный data у text-payload с файлом не выдумывает значение', () => {
    const parsed = PipelineDataPayloadSchema.parse(payload({ data: undefined, files: [photo] }));
    expect(parsed.data).toBeUndefined();
    expect(parsed.files).toHaveLength(1);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['text с числом', { kind: 'text', data: 42 }, 'data'],
    ['text без data и files', { kind: 'text', data: undefined }, 'data'],
    ['json со строкой', { kind: 'json', data: 'строка' }, 'data'],
    ['json с null', { kind: 'json', data: null }, 'data'],
    ['link без url', { kind: 'link', data: { title: 'x' } }, 'data'],
    ['link с невалидным url', { kind: 'link', data: { url: 'не ссылка' } }, 'data'],
    ['image без файлов', { kind: 'image', data: undefined }, 'files'],
    ['video с пустым files', { kind: 'video', data: undefined, files: [] }, 'files'],
    ['неизвестный kind', { kind: 'binary' }, 'kind'],
    ['бинарь в data', { kind: 'json', data: new Uint8Array([1, 2, 3]) }, 'data'],
    ['data не сериализуется', { kind: 'json', data: { n: 10n } }, 'data'],
    ['без origin', { origin: undefined }, 'origin'],
    ['origin без tenantId', { origin: { ...origin, tenantId: undefined } }, 'origin.tenantId'],
    ['meta с объектом', { meta: { nested: { a: 1 } } }, 'meta.nested'],
    ['lineage не UUID', { lineage: ['parent'] }, 'lineage.0'],
    [
      'elementVersion не semver',
      { producedBy: { nodeId: NODE_ID, elementKey: 'llm.transform', elementVersion: 'v1' } },
      'producedBy.elementVersion',
    ],
    ['лишнее поле', { extra: true }, ''],
  ])('отклоняет: %s', (_name, overrides, path) => {
    const found = issues({ ...payload(), ...overrides });
    expect(found.length).toBeGreaterThan(0);
    expect(found.some((issue) => issue.startsWith(`${path}:`))).toBe(true);
  });

  it(`отклоняет data больше ${MAX_INLINE_DATA_BYTES} байт и принимает ровно на границе`, () => {
    // JSON.stringify строки добавляет две кавычки.
    const atLimit = 'a'.repeat(MAX_INLINE_DATA_BYTES - 2);
    expect(issues(payload({ data: atLimit }))).toEqual([]);
    const overLimit = `${atLimit}a`;
    expect(issues(payload({ data: overLimit })).join('\n')).toContain('file://');
  });

  it('считает предел в байтах UTF-8, а не в символах', () => {
    const cyrillic = 'я'.repeat(MAX_INLINE_DATA_BYTES / 2); // 2 байта на символ + кавычки
    expect(cyrillic.length).toBeLessThan(MAX_INLINE_DATA_BYTES);
    expect(issues(payload({ data: cyrillic }))).not.toEqual([]);
  });
});

describe('NodeInputSchema', () => {
  it('принимает current и историю для full_history', () => {
    const parent = payload({ payloadId: '01937a5e-c000-7a7e-9f5c-6b8a0c2d4e5f' });
    const input = { current: payload({ lineage: [parent.payloadId] }), history: [parent] };
    expect(NodeInputSchema.parse(input).history).toHaveLength(1);
  });

  it('отклоняет невалидный payload в истории', () => {
    expect(
      NodeInputSchema.safeParse({ current: payload(), history: [{ kind: 'text' }] }).success,
    ).toBe(false);
  });
});

describe('utf8ByteLength', () => {
  it.each([
    ['', 0],
    ['abc', 3],
    ['я', 2],
    ['€', 3],
    ['😀', 4],
  ])('%j → %i байт', (value, bytes) => {
    expect(utf8ByteLength(value)).toBe(bytes);
  });
});
