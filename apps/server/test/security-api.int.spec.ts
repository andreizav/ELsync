import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AiProviderSchema,
  ErrorResponseSchema,
  MeResponseSchema,
  SettingDefinitionSchema,
  SettingValueViewSchema,
  type AiProvider,
  type SettingValueView,
} from '@elsync/shared';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { createLogger } from '../src/logging/logger.js';
import { PinoNestLogger } from '../src/logging/pino-nest-logger.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { SecretValue } from '../src/secrets/secret-value.js';
import { SecretsService } from '../src/secrets/secrets.service.js';

/** Значения, которые не должны появиться ни в ответах API, ни в логах, ни в аудите. */
const KEY_1 = `sk-ant-api03-${randomBytes(18).toString('hex')}`;
const KEY_2 = `sk-ant-api03-${randomBytes(18).toString('hex')}`;
const CLIENT_SECRET = `plain-${randomBytes(16).toString('hex')}`;
const ALL_SECRETS = [KEY_1, KEY_2, CLIENT_SECRET];

function expectNoSecrets(text: string, where: string): void {
  for (const secret of ALL_SECRETS) {
    expect(text.includes(secret), `${where} содержит значение секрета`).toBe(false);
    // и хвост без префикса — на случай частичного вывода
    expect(text.includes(secret.slice(14)), `${where} содержит часть секрета`).toBe(false);
  }
}

describe('REST /me, /settings/*, /providers/* на реальной БД (T03)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const logChunks: string[] = [];

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    const destination = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        logChunks.push(chunk.toString());
        callback();
      },
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // Qdrant здесь не нужен: проверяются секреты, настройки и провайдеры.
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .compile();
    app = configureApp(
      moduleRef.createNestApplication({
        logger: new PinoNestLogger(createLogger({ level: 'trace', destination })),
      }),
    );
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`;
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await res.text();
    expectNoSecrets(text, `${method} ${path}`);
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  }

  const errorCode = (json: unknown): string => ErrorResponseSchema.parse(json).error.code;

  it('GET /me — владелец из seed в режиме LOCAL_OWNER', async () => {
    const { status, json } = await call('GET', '/me');
    expect(status).toBe(200);
    expect(MeResponseSchema.parse(json)).toMatchObject({
      tenantId: LOCAL_TENANT_ID,
      authMode: 'LOCAL_OWNER',
      isOwner: true,
      user: { role: 'OWNER', isLocalOwner: true },
    });
  });

  describe('providers', () => {
    let anthropic: AiProvider;

    it('POST: ключ шифруется, в ответе только ••••last4', async () => {
      const { status, json } = await call('POST', '/providers', {
        type: 'ANTHROPIC',
        name: 'Anthropic',
        apiKey: `  ${KEY_1}\n`,
      });
      expect(status).toBe(201);
      anthropic = AiProviderSchema.parse(json);
      expect(anthropic.apiKey).toMatchObject({
        last4: KEY_1.slice(-4),
        masked: `••••${KEY_1.slice(-4)}`,
      });

      const row = await prisma.secret.findUniqueOrThrow({
        where: { id: anthropic.apiKey?.secretId ?? '' },
      });
      expect(row).toMatchObject({
        tenantId: LOCAL_TENANT_ID,
        keyVersion: 1,
        name: `provider:${anthropic.id}.apiKey`,
      });
      expect(Buffer.from(row.ciphertext).toString('latin1')).not.toContain(KEY_1.slice(14));
      // Значение доступно только серверу и только как SecretValue.
      const revealed = await app.get(SecretsService).reveal(LOCAL_TENANT_ID, row.id);
      expect(revealed).toBeInstanceOf(SecretValue);
      expect(revealed.reveal()).toBe(KEY_1);
    });

    it('GET: список без значений ключей', async () => {
      const { status, json } = await call('GET', '/providers');
      expect(status).toBe(200);
      const list = z.array(AiProviderSchema).parse(json);
      expect(list.find((p) => p.id === anthropic.id)?.apiKey?.masked).toBe(
        `••••${KEY_1.slice(-4)}`,
      );
    });

    it('PATCH: замена ключа сохраняет secretId, меняет last4 и сбрасывает lastCheck', async () => {
      await prisma.aiProvider.update({
        where: { id: anthropic.id },
        data: { lastCheckAt: new Date(), lastCheckOk: true },
      });
      const { status, json } = await call('PATCH', `/providers/${anthropic.id}`, {
        apiKey: KEY_2,
        name: 'Claude',
      });
      expect(status).toBe(200);
      const updated = AiProviderSchema.parse(json);
      expect(updated).toMatchObject({ name: 'Claude', lastCheckAt: null, lastCheckOk: null });
      expect(updated.apiKey?.secretId).toBe(anthropic.apiKey?.secretId);
      expect(updated.apiKey?.last4).toBe(KEY_2.slice(-4));
      const revealed = await app
        .get(SecretsService)
        .reveal(LOCAL_TENANT_ID, updated.apiKey?.secretId ?? '');
      expect(revealed.reveal()).toBe(KEY_2);
    });

    it('валидация: облачному провайдеру нельзя убрать ключ, ключ в URL запрещён', async () => {
      const remove = await call('PATCH', `/providers/${anthropic.id}`, { apiKey: null });
      expect(remove.status).toBe(400);
      expect(errorCode(remove.json)).toBe('PROVIDER_CONFIG_INVALID');

      const noKey = await call('POST', '/providers', { type: 'GEMINI', name: 'G' });
      expect(noKey.status).toBe(400);
      expect(errorCode(noKey.json)).toBe('VALIDATION_FAILED');

      const credsInUrl = await call('POST', '/providers', {
        type: 'OPENAI_COMPAT',
        name: 'X',
        baseUrl: `http://user:${CLIENT_SECRET}@127.0.0.1:8000`,
      });
      expect(credsInUrl.status).toBe(400);

      const unknown = await call('PATCH', `/providers/${randomUUID()}`, { name: 'x' });
      expect(unknown.status).toBe(404);
      expect(errorCode(unknown.json)).toBe('PROVIDER_NOT_FOUND');
    });

    it('Ollama без ключа; baseUrl убрать нельзя', async () => {
      const created = await call('POST', '/providers', {
        type: 'OLLAMA',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434',
      });
      expect(created.status).toBe(201);
      const ollama = AiProviderSchema.parse(created.json);
      expect(ollama.apiKey).toBeNull();
      expect((await call('PATCH', `/providers/${ollama.id}`, { baseUrl: null })).status).toBe(400);
      expect((await call('DELETE', `/providers/${ollama.id}`)).status).toBe(204);
    });

    it('DELETE: провайдер из профиля модели — 409, иначе удаляется вместе с секретом', async () => {
      await prisma.modelProfile.update({
        where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose: 'routine_build' } },
        data: { primary: { providerId: anthropic.id, modelId: 'model-from-list' } },
      });
      const inUse = await call('DELETE', `/providers/${anthropic.id}`);
      expect(inUse.status).toBe(409);
      expect(ErrorResponseSchema.parse(inUse.json).error).toMatchObject({
        code: 'PROVIDER_IN_USE',
        details: { purposes: ['routine_build'] },
      });

      await prisma.modelProfile.update({
        where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose: 'routine_build' } },
        data: { primary: Prisma.JsonNull },
      });
      expect((await call('DELETE', `/providers/${anthropic.id}`)).status).toBe(204);
      expect(
        await prisma.secret.findUnique({ where: { id: anthropic.apiKey?.secretId ?? '' } }),
      ).toBeNull();
      expect(await prisma.aiProvider.count({ where: { id: anthropic.id } })).toBe(0);
    });
  });

  describe('settings', () => {
    it('GET /settings/definitions — определения из seed по контракту', async () => {
      const { status, json } = await call('GET', '/settings/definitions');
      expect(status).toBe(200);
      const definitions = z.array(SettingDefinitionSchema).parse(json);
      expect(definitions.map((d) => d.key)).toEqual(
        expect.arrayContaining(['google.oauth.clientSecret', 'ui.language', 'engine.confirmScope']),
      );
      expect(definitions.find((d) => d.key === 'ui.language')?.options).toEqual(['ru', 'en']);
    });

    it('PUT секрета: шифруется, наружу только SecretMeta; GET /values маскирует', async () => {
      const put = await call('PUT', '/settings/values/google.oauth.clientSecret', {
        value: CLIENT_SECRET,
      });
      expect(put.status).toBe(200);
      const view = SettingValueViewSchema.parse(put.json);
      expect(view).toMatchObject({
        isSet: true,
        value: null,
        secret: { last4: CLIENT_SECRET.slice(-4) },
      });

      const list = z
        .array(SettingValueViewSchema)
        .parse((await call('GET', '/settings/values')).json);
      const stored = list.find((v) => v.key === 'google.oauth.clientSecret');
      expect(stored?.secret?.masked).toBe(`••••${CLIENT_SECRET.slice(-4)}`);
      const row = await prisma.secret.findUniqueOrThrow({
        where: {
          tenantId_name: { tenantId: LOCAL_TENANT_ID, name: 'setting:google.oauth.clientSecret' },
        },
      });
      expect(row.id).toBe(view.secret?.secretId);
    });

    it('PUT обычной настройки валидируется по типу определения', async () => {
      const bad = await call('PUT', '/settings/values/ui.language', { value: 'de' });
      expect(bad.status).toBe(400);
      expect(errorCode(bad.json)).toBe('SETTING_VALUE_INVALID');

      const ok = await call('PUT', '/settings/values/ui.language', { value: 'en' });
      expect(ok.status).toBe(200);
      expect(SettingValueViewSchema.parse(ok.json)).toMatchObject({
        value: 'en',
        isSet: true,
        secret: null,
      });

      expect((await call('PUT', '/settings/values/no.such.setting', { value: 'x' })).status).toBe(
        404,
      );
      expect((await call('PUT', '/settings/values/Bad%20Key', { value: 'x' })).status).toBe(400);
      expect((await call('PUT', '/settings/values/ui.language', {})).status).toBe(400);
    });

    it('PUT null сбрасывает значение, секрет удаляется', async () => {
      const cleared = await call('PUT', '/settings/values/google.oauth.clientSecret', {
        value: null,
      });
      expect(cleared.status).toBe(200);
      expect(SettingValueViewSchema.parse(cleared.json)).toMatchObject({
        isSet: false,
        secret: null,
      });
      expect(
        await prisma.secret.count({
          where: { tenantId: LOCAL_TENANT_ID, name: 'setting:google.oauth.clientSecret' },
        }),
      ).toBe(0);
      const list: SettingValueView[] = z
        .array(SettingValueViewSchema)
        .parse((await call('GET', '/settings/values')).json);
      expect(list.find((v) => v.key === 'ui.language')?.value).toBe('en');
    });
  });

  it('AuditLog: изменения секретов, настроек и провайдеров — без значений', async () => {
    const audit = await prisma.auditLog.findMany({
      where: { tenantId: LOCAL_TENANT_ID },
      orderBy: { at: 'asc' },
    });
    const actions = new Set(audit.map((entry) => entry.action));
    for (const action of [
      'secret.put',
      'secret.delete',
      'provider.create',
      'provider.update',
      'provider.delete',
      'setting.update',
      'setting.clear',
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    // Актор обязателен: пользователь (REST) и/или агентская задача (worktree/MCP, T08a).
    expect(
      audit.every((entry) => entry.actorUserId !== null || entry.actorAgentJobId !== null),
    ).toBe(true);
    expectNoSecrets(JSON.stringify(audit), 'audit_logs');
  });

  it('логи pino за весь прогон не содержат значений секретов', () => {
    // Даже явная попытка залогировать секрет проходит через redact и SecretScrubber.
    const logger = new Logger('LeakProbe');
    logger.log({ provider: { apiKey: KEY_1 }, headers: { authorization: `Bearer ${KEY_2}` } });
    logger.warn(`ключ ${KEY_1} и ${new SecretValue(CLIENT_SECRET)}`);
    logger.error(new Error(`provider failed for ${KEY_2}`));

    const text = logChunks.join('');
    expect(text).toContain('LeakProbe');
    expect(text).toContain('[REDACTED]');
    expectNoSecrets(text, 'логи pino');
  });
});
