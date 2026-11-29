import { describe, expect, it } from 'vitest';
import { AccessScopeSchema, MeResponseSchema, accessScope } from './auth.js';
import {
  AiProviderSchema,
  CreateAiProviderRequestSchema,
  PutSettingValueRequestSchema,
  SecretMetaSchema,
  UpdateAiProviderRequestSchema,
  maskSecret,
  settingValueSchema,
} from './settings.js';

const ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';

describe('AccessScope и /me', () => {
  it('scope — * или routine/folder/device с UUID', () => {
    expect(AccessScopeSchema.safeParse('*').success).toBe(true);
    expect(AccessScopeSchema.safeParse(accessScope('routine', ID)).success).toBe(true);
    expect(AccessScopeSchema.safeParse('routine:*').success).toBe(false);
    expect(AccessScopeSchema.safeParse(`run:${ID}`).success).toBe(false);
  });

  it('MeResponse отклоняет неизвестное действие', () => {
    const me = {
      user: { id: ID, displayName: 'Владелец', email: null, role: 'OWNER', isLocalOwner: true },
      tenantId: 'local',
      authMode: 'LOCAL_OWNER',
      isOwner: true,
      actions: ['view', 'publish', 'admin'],
      grants: [],
    };
    expect(MeResponseSchema.safeParse(me).success).toBe(true);
    expect(MeResponseSchema.safeParse({ ...me, actions: ['delete'] }).success).toBe(false);
  });
});

describe('секреты в API', () => {
  it('маска показывает только last4', () => {
    expect(maskSecret('a1b2')).toBe('••••a1b2');
    expect(maskSecret(null)).toBe('••••');
  });

  it('SecretMeta не допускает поле value', () => {
    const meta = {
      secretId: ID,
      label: 'provider',
      last4: 'a1b2',
      masked: '••••a1b2',
      updatedAt: '2026-11-29T10:00:00.000Z',
    };
    expect(SecretMetaSchema.safeParse(meta).success).toBe(true);
    expect(SecretMetaSchema.safeParse({ ...meta, value: 'sk-ant-xxx' }).success).toBe(false);
    expect(
      AiProviderSchema.safeParse({
        id: ID,
        type: 'ANTHROPIC',
        name: 'Anthropic',
        baseUrl: null,
        enabled: true,
        apiKey: { ...meta, value: 'sk-ant-xxx' },
        lastCheckAt: null,
        lastCheckOk: null,
      }).success,
    ).toBe(false);
  });
});

describe('значения настроек', () => {
  it.each([
    [{ type: 'string' }, 'abc', 42],
    [{ type: 'number' }, 1.5, '1.5'],
    [{ type: 'boolean' }, false, 'false'],
    [{ type: 'select', options: ['ru', 'en'] }, 'en', 'de'],
    [{ type: 'secret' }, '  token-value  ', '   '],
    [{ type: 'json' }, { a: [1, null] }, () => 1],
  ] as const)('%o: принимает %o, отклоняет %o', (definition, ok, bad) => {
    const schema = settingValueSchema(definition);
    expect(schema.safeParse(ok).success).toBe(true);
    expect(schema.safeParse(bad).success).toBe(false);
  });

  it('секрет обрезается по краям, null в PUT — сброс', () => {
    expect(settingValueSchema({ type: 'secret' }).parse('  token-value  ')).toBe('token-value');
    expect(PutSettingValueRequestSchema.parse({ value: null })).toEqual({ value: null });
    expect(PutSettingValueRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('провайдеры', () => {
  it('облачным провайдерам нужен ключ, Ollama — адрес', () => {
    expect(CreateAiProviderRequestSchema.safeParse({ type: 'ANTHROPIC', name: 'A' }).success).toBe(
      false,
    );
    expect(
      CreateAiProviderRequestSchema.parse({ type: 'ANTHROPIC', name: 'A', apiKey: 'sk-ant-1' })
        .enabled,
    ).toBe(true);
    expect(CreateAiProviderRequestSchema.safeParse({ type: 'OLLAMA', name: 'O' }).success).toBe(
      false,
    );
    expect(
      CreateAiProviderRequestSchema.safeParse({
        type: 'OLLAMA',
        name: 'O',
        baseUrl: 'http://127.0.0.1:11434',
      }).success,
    ).toBe(true);
  });

  it.each([
    ['учётные данные в URL', 'http://user:pass@127.0.0.1:11434'],
    ['не http', 'file:///etc/passwd'],
    ['не URL', 'localhost'],
  ])('baseUrl отклоняется: %s', (_name, baseUrl) => {
    expect(
      CreateAiProviderRequestSchema.safeParse({ type: 'OPENAI_COMPAT', name: 'X', baseUrl })
        .success,
    ).toBe(false);
  });

  it('PATCH: null удаляет ключ, пустой PATCH отклоняется', () => {
    expect(UpdateAiProviderRequestSchema.parse({ apiKey: null })).toEqual({ apiKey: null });
    expect(UpdateAiProviderRequestSchema.safeParse({}).success).toBe(false);
  });
});
