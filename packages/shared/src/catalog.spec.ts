import { describe, expect, it } from 'vitest';
import { AgentPromptSchema, UserInputRequestSchema } from './agent.js';
import { ElementManifestSchema, type ElementManifest } from './element.js';
import { ExperiencePayloadSchema } from './memory.js';
import { ModelProfileSchema, SettingDefinitionSchema } from './settings.js';

const grayscale: ElementManifest = {
  key: 'image.grayscale',
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Ч/б', en: 'Grayscale' },
  description: { ru: 'Перевод в оттенки серого', en: 'Convert to grayscale' },
  inputKinds: ['image'],
  outputKinds: ['image'],
  configSchema: { type: 'object', properties: {} },
};

describe('ElementManifestSchema', () => {
  it('принимает манипулятор, источник и приёмник', () => {
    expect(ElementManifestSchema.safeParse(grayscale).success).toBe(true);
    const source = {
      ...grayscale,
      key: 'local.folder.source',
      kind: 'SOURCE',
      inputKinds: [],
      outputKinds: ['file'],
      supportsWatch: true,
    };
    expect(ElementManifestSchema.safeParse(source).success).toBe(true);
    const receiver = {
      ...grayscale,
      key: 'local.folder.receiver',
      kind: 'RECEIVER',
      outputKinds: [],
      preserveIncomingKindDefault: true,
    };
    expect(ElementManifestSchema.safeParse(receiver).success).toBe(true);
  });

  it.each([
    ['SOURCE со входами', { kind: 'SOURCE', supportsWatch: true }],
    ['RECEIVER с выходами', { kind: 'RECEIVER' }],
    ['MANIPULATOR без входов', { inputKinds: [] }],
    ['повтор kind', { inputKinds: ['image', 'image'] }],
    ['supportsWatch у манипулятора', { supportsWatch: true }],
    ['preserveIncomingKindDefault у манипулятора', { preserveIncomingKindDefault: true }],
    ['версия не semver', { version: '1.0' }],
    ['ключ без точки', { key: 'grayscale' }],
    ['ключ с заглавными', { key: 'Image.Grayscale' }],
    ['нет en-названия', { name: { ru: 'Ч/б' } }],
    ['requiredSecrets с плохим ключом', { requiredSecrets: ['Google OAuth'] }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(ElementManifestSchema.safeParse({ ...grayscale, ...overrides }).success).toBe(false);
  });
});

describe('SettingDefinitionSchema', () => {
  const base = {
    key: 'ui.language',
    group: 'language',
    label: { ru: 'Язык', en: 'Language' },
    required: true,
    origin: 'BUILTIN',
  };

  it('select требует уникальные options, остальные типы — без options', () => {
    expect(
      SettingDefinitionSchema.safeParse({ ...base, type: 'select', options: ['ru', 'en'] }).success,
    ).toBe(true);
    expect(SettingDefinitionSchema.safeParse({ ...base, type: 'select' }).success).toBe(false);
    expect(
      SettingDefinitionSchema.safeParse({ ...base, type: 'select', options: ['ru', 'ru'] }).success,
    ).toBe(false);
    expect(
      SettingDefinitionSchema.safeParse({ ...base, type: 'secret', options: ['x'] }).success,
    ).toBe(false);
    expect(SettingDefinitionSchema.safeParse({ ...base, type: 'secret' }).success).toBe(true);
  });

  it.each([
    ['неизвестный type', { type: 'password' }],
    ['неизвестный origin', { type: 'string', origin: 'USER' }],
    ['ключ с пробелом', { type: 'string', key: 'ui language' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(SettingDefinitionSchema.safeParse({ ...base, ...overrides }).success).toBe(false);
  });
});

describe('ModelProfileSchema', () => {
  it('пустой профиль — primary null и пустые fallbacks', () => {
    expect(
      ModelProfileSchema.parse({ purpose: 'routine_build', primary: null, fallbacks: [] }).primary,
    ).toBeNull();
  });

  it('отклоняет неизвестное назначение и modelId без провайдера', () => {
    expect(
      ModelProfileSchema.safeParse({ purpose: 'chat', primary: null, fallbacks: [] }).success,
    ).toBe(false);
    expect(
      ModelProfileSchema.safeParse({
        purpose: 'element_runtime',
        primary: { modelId: 'm' },
        fallbacks: [],
      }).success,
    ).toBe(false);
  });
});

describe('AgentPromptSchema', () => {
  const base = { text: 'Сделай ч/б копии фото', inputMode: 'text', model: { agent: 'claude_cli' } };
  const folderId = '1b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';

  it.each([
    ['CREATE_ROUTINE без папки', { kind: 'CREATE_ROUTINE' }],
    ['EDIT_NODE без nodeId', { kind: 'EDIT_NODE', routineId: folderId }],
    ['CREATE_ELEMENT без elementKind', { kind: 'CREATE_ELEMENT' }],
    ['пустой текст', { kind: 'ADD_SETTING', text: '' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(AgentPromptSchema.safeParse({ ...base, ...overrides }).success).toBe(false);
  });

  it('принимает CREATE_ROUTINE с папкой и ADD_SETTING без привязок', () => {
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'CREATE_ROUTINE', folderId }).success).toBe(
      true,
    );
    expect(AgentPromptSchema.safeParse({ ...base, kind: 'ADD_SETTING' }).success).toBe(true);
  });
});

describe('UserInputRequestSchema', () => {
  const base = {
    id: '01937a5e-0001-7000-8000-000000000001',
    jobId: '01937a5e-0002-7000-8000-000000000002',
    title: 'Ключ бота',
    body: 'Вставьте токен',
    status: 'PENDING',
  };

  it('CHOICE требует options, QR — qrPayload', () => {
    expect(UserInputRequestSchema.safeParse({ ...base, kind: 'CHOICE' }).success).toBe(false);
    expect(
      UserInputRequestSchema.safeParse({
        ...base,
        kind: 'CHOICE',
        options: [{ id: 'a', label: 'A' }],
      }).success,
    ).toBe(true);
    expect(UserInputRequestSchema.safeParse({ ...base, kind: 'QR' }).success).toBe(false);
    expect(
      UserInputRequestSchema.safeParse({ ...base, kind: 'SECRET', settingKey: 'telegram.botToken' })
        .success,
    ).toBe(true);
  });
});

describe('ExperiencePayloadSchema', () => {
  const point = {
    tenant_id: 'local',
    namespace: 'routine:0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    kind: 'routine_architecture',
    ref: { routineId: '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b' },
    title: 'Ч/б фото',
    text: 'Делает ч/б копии фото из папки Drive',
    graph_summary: 'gdrive.folder.source → image.grayscale → gdrive.folder.receiver',
    success: true,
    lang: 'ru',
    created_at: '2026-11-29T10:00:00.000Z',
  };

  it('принимает точку §7.3 и требует tenant_id', () => {
    expect(ExperiencePayloadSchema.safeParse(point).success).toBe(true);
    const { tenant_id: _tenant, ...withoutTenant } = point;
    expect(ExperiencePayloadSchema.safeParse(withoutTenant).success).toBe(false);
    expect(ExperiencePayloadSchema.safeParse({ ...point, kind: 'chat_log' }).success).toBe(false);
  });
});
