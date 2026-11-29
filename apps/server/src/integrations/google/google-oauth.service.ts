import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  GOOGLE_DRIVE_READONLY_SCOPE,
  ScopeUpgradeRecordSchema,
  type GoogleAccountView,
  type GoogleAuthUrlQuery,
  type GoogleAuthUrlResponse,
  type GoogleCallbackQuery,
  type GooglePickerConfigResponse,
  type GoogleScopeUpgradeRequest,
  type ScopeUpgradeRecord,
} from '@elsync/shared';
import { z } from 'zod';
import { AuditService, type AuditActor } from '../../audit/audit.service.js';
import { ElsyncError } from '../../common/elsync-error.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { RedisService } from '../../redis/redis.service.js';
import { SecretValue } from '../../secrets/secret-value.js';
import { SECRET_META_SELECT, SecretsService, toSecretMeta } from '../../secrets/secrets.service.js';

export const GOOGLE_OAUTH_TRANSPORT = Symbol('GOOGLE_OAUTH_TRANSPORT');

export interface GoogleTokenExchangeResult {
  accessToken: string;
  refreshToken?: string;
  expiresInSec: number;
  scopes: string[];
}

export interface GoogleOAuthTransport {
  exchangeCode(params: {
    code: string;
    codeVerifier: string;
    clientId: string;
    clientSecret: SecretValue;
    redirectUri: string;
  }): Promise<GoogleTokenExchangeResult>;
  refreshAccessToken(params: {
    refreshToken: SecretValue;
    clientId: string;
    clientSecret: SecretValue;
  }): Promise<GoogleTokenExchangeResult>;
  getUserEmail(accessToken: string): Promise<string>;
}

interface PendingOAuthState {
  tenantId: string;
  codeVerifier: string;
  redirectUri: string;
  mode: 'connect' | 'scope_upgrade';
  accountRecordId?: string;
  expiresAtMs: number;
}

interface CachedAccessToken {
  value: SecretValue;
  expiresAtMs: number;
}

const STATE_TTL_SEC = 600;
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const BASE_SCOPES = ['openid', 'email', GOOGLE_DRIVE_FILE_SCOPE] as const;

const tokenEndpointSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
});

const userInfoSchema = z.object({
  email: z.string().email(),
});

function base64Url(buf: Buffer): string {
  return buf.toString('base64url');
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function normalizeGoogleAccountId(accountIdOrEmail: string): string {
  const trimmed = accountIdOrEmail.trim();
  return trimmed.startsWith('google:') ? trimmed.slice('google:'.length) : trimmed;
}

/**
 * Допустимы только loopback (`localhost` / `127.0.0.1` / `[::1]`) или HTTPS Tailscale (`*.ts.net`) — §13.5.
 * Google не принимает LAN-IP (`192.168.*`, `10.*` и т.п.) как redirect URI (§17 риск 2).
 */
export function validateGoogleRedirectUri(rawUri?: string): string {
  const candidate =
    rawUri?.trim() ||
    process.env['GOOGLE_OAUTH_REDIRECT_URI']?.trim() ||
    'http://localhost:8080/api/v1/integrations/google/callback';

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ElsyncError(
      'GOOGLE_REDIRECT_URI_INVALID',
      'Некорректный redirectUri для Google OAuth',
      { redirectUri: candidate },
      { status: 400 },
    );
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopbackHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isLoopback =
    isLoopbackHost && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  const isTailscaleHttps = parsed.protocol === 'https:' && host.endsWith('.ts.net');

  if (!isLoopback && !isTailscaleHttps) {
    throw new ElsyncError(
      'GOOGLE_REDIRECT_URI_INVALID',
      'Google OAuth redirectUri допускает только localhost/127.0.0.1 или https://*.ts.net',
      { redirectUri: candidate },
      { status: 400 },
    );
  }
  return parsed.toString();
}

export function createFetchGoogleOAuthTransport(): GoogleOAuthTransport {
  return {
    async exchangeCode(params) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        code_verifier: params.codeVerifier,
        client_id: params.clientId,
        client_secret: params.clientSecret.reveal(),
        redirect_uri: params.redirectUri,
      });
      const res = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new ElsyncError(
          'GOOGLE_OAUTH_TOKEN_ERROR',
          `Ошибка обмена кода Google OAuth (HTTP ${res.status})`,
          { status: res.status, body: text.slice(0, 500) },
          { status: 502 },
        );
      }
      const json = tokenEndpointSchema.parse(await res.json());
      return {
        accessToken: json.access_token,
        ...(json.refresh_token && { refreshToken: json.refresh_token }),
        expiresInSec: json.expires_in ?? 3600,
        scopes: (json.scope ?? '').split(/\s+/).filter(Boolean),
      };
    },

    async refreshAccessToken(params) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: params.refreshToken.reveal(),
        client_id: params.clientId,
        client_secret: params.clientSecret.reveal(),
      });
      const res = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new ElsyncError(
          'GOOGLE_OAUTH_REFRESH_ERROR',
          `Не удалось обновить access token Google (HTTP ${res.status})`,
          { status: res.status, body: text.slice(0, 500) },
          { status: 502 },
        );
      }
      const json = tokenEndpointSchema.parse(await res.json());
      return {
        accessToken: json.access_token,
        ...(json.refresh_token && { refreshToken: json.refresh_token }),
        expiresInSec: json.expires_in ?? 3600,
        scopes: (json.scope ?? '').split(/\s+/).filter(Boolean),
      };
    },

    async getUserEmail(accessToken) {
      const res = await fetch(GOOGLE_USERINFO_URL, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        throw new ElsyncError(
          'GOOGLE_USERINFO_ERROR',
          `Не удалось получить профиль Google (HTTP ${res.status})`,
          { status: res.status },
          { status: 502 },
        );
      }
      const parsed = userInfoSchema.parse(await res.json());
      return parsed.email;
    },
  };
}

/**
 * OAuth 2.0 (PKCE + state + loopback/Tailscale) и управление подключениями Google (§13.5, §8.2).
 * Access-токен хранится только в памяти; refresh-токен — в `Secret` (AES-256-GCM).
 */
@Injectable()
export class GoogleOAuthService {
  private readonly pendingStates = new Map<string, PendingOAuthState>();
  private readonly accessTokens = new Map<string, CachedAccessToken>();
  private readonly transport: GoogleOAuthTransport;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    @Optional() @Inject(GOOGLE_OAUTH_TRANSPORT) transport?: GoogleOAuthTransport | null,
  ) {
    this.transport = transport ?? createFetchGoogleOAuthTransport();
  }

  async createAuthUrl(
    tenantId: string,
    query: GoogleAuthUrlQuery = {},
  ): Promise<GoogleAuthUrlResponse> {
    const { clientId } = await this.readOAuthCredentials(tenantId);
    const redirectUri = validateGoogleRedirectUri(query.redirectUri);
    const state = base64Url(randomBytes(24));
    const codeVerifier = base64Url(randomBytes(32));

    await this.savePendingState(state, {
      tenantId,
      codeVerifier,
      redirectUri,
      mode: 'connect',
      expiresAtMs: Date.now() + STATE_TTL_SEC * 1000,
    });

    const url = new URL(GOOGLE_AUTH_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', BASE_SCOPES.join(' '));
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
    url.searchParams.set('code_challenge_method', 'S256');

    return { authUrl: url.toString(), state, redirectUri };
  }

  async handleCallback(
    tenantId: string,
    query: GoogleCallbackQuery,
    actor: AuditActor,
  ): Promise<GoogleAccountView> {
    const pending = await this.consumePendingState(query.state);
    if (!pending || pending.tenantId !== tenantId) {
      throw new ElsyncError(
        'GOOGLE_OAUTH_STATE_INVALID',
        'Состояние OAuth не найдено, просрочено или принадлежит другому tenant',
        undefined,
        { status: 400 },
      );
    }

    const redirectUri = query.redirectUri
      ? validateGoogleRedirectUri(query.redirectUri)
      : pending.redirectUri;
    if (redirectUri !== pending.redirectUri) {
      throw new ElsyncError(
        'GOOGLE_REDIRECT_URI_MISMATCH',
        'redirectUri не совпадает с исходным запросом OAuth',
        { expected: pending.redirectUri, actual: redirectUri },
        { status: 400 },
      );
    }

    const { clientId, clientSecret } = await this.readOAuthCredentials(tenantId);
    const exchanged = await this.transport.exchangeCode({
      code: query.code,
      codeVerifier: pending.codeVerifier,
      clientId,
      clientSecret,
      redirectUri,
    });

    const email = await this.transport.getUserEmail(exchanged.accessToken);
    const grantedScopes = [...new Set(exchanged.scopes)];

    const account = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.oAuthConnection.findUnique({
        where: {
          tenantId_provider_accountEmail: { tenantId, provider: 'google', accountEmail: email },
        },
        include: { refreshSecret: { select: SECRET_META_SELECT } },
      });

      const refreshSecretId = exchanged.refreshToken
        ? (
            await this.secrets.put(
              tenantId,
              `oauth:google:${email}`,
              exchanged.refreshToken,
              actor,
              tx,
            )
          ).secretId
        : existing?.refreshSecretId;

      if (!refreshSecretId) {
        throw new ElsyncError(
          'GOOGLE_REFRESH_TOKEN_MISSING',
          'Google OAuth не вернул refresh_token; повторите подключение с prompt=consent',
          { email },
          { status: 400 },
        );
      }

      const nowIso = new Date().toISOString();
      const prevUpgrades = z
        .array(ScopeUpgradeRecordSchema)
        .catch([])
        .parse(existing?.scopeUpgrades ?? []);
      const hasReadonly = grantedScopes.includes(GOOGLE_DRIVE_READONLY_SCOPE);
      const nextUpgrades: ScopeUpgradeRecord[] = prevUpgrades.map((u) =>
        hasReadonly && u.scope === 'drive.readonly' && !u.grantedAt
          ? { ...u, grantedAt: nowIso }
          : u,
      );

      const saved = existing
        ? await tx.oAuthConnection.update({
            where: { id: existing.id },
            data: {
              scopes: grantedScopes,
              refreshSecretId,
              scopeUpgrades: nextUpgrades as unknown as Prisma.InputJsonValue,
            },
            include: { refreshSecret: { select: SECRET_META_SELECT } },
          })
        : await tx.oAuthConnection.create({
            data: {
              tenantId,
              provider: 'google',
              accountEmail: email,
              scopes: grantedScopes,
              refreshSecretId,
              scopeUpgrades: nextUpgrades as unknown as Prisma.InputJsonValue,
            },
            include: { refreshSecret: { select: SECRET_META_SELECT } },
          });

      await this.audit.record(
        {
          tenantId,
          actor,
          action:
            pending.mode === 'scope_upgrade'
              ? 'google.oauth.scope_upgrade.granted'
              : 'google.oauth.connect',
          target: `oauth:${saved.id}`,
          details: { accountEmail: email, scopes: grantedScopes },
        },
        tx,
      );

      return saved;
    });

    this.cacheAccessToken(tenantId, account.id, exchanged.accessToken, exchanged.expiresInSec);
    return toGoogleAccountView(account);
  }

  async listAccounts(tenantId: string): Promise<GoogleAccountView[]> {
    const rows = await this.prisma.oAuthConnection.findMany({
      where: { tenantId, provider: 'google' },
      include: { refreshSecret: { select: SECRET_META_SELECT } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toGoogleAccountView);
  }

  async deleteAccount(tenantId: string, id: string, actor: AuditActor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const conn = await tx.oAuthConnection.findFirst({
        where: { id, tenantId, provider: 'google' },
      });
      if (!conn) {
        throw new ElsyncError(
          'GOOGLE_ACCOUNT_NOT_FOUND',
          'Подключение Google не найдено',
          { id },
          { status: 404 },
        );
      }
      await tx.oAuthConnection.delete({ where: { id: conn.id } });
      await this.secrets.delete(tenantId, conn.refreshSecretId, actor, tx);
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'google.oauth.disconnect',
          target: `oauth:${conn.id}`,
          details: { accountEmail: conn.accountEmail },
        },
        tx,
      );
    });
    this.accessTokens.delete(`${tenantId}:${id}`);
  }

  /**
   * Инкрементальный дозапрос `drive.readonly` (только OWNER, §13.5).
   * Пишет запрос в `OAuthConnection.scopeUpgrades` и `AuditLog`, возвращает URL с `include_granted_scopes=true`.
   */
  async requestScopeUpgrade(
    tenantId: string,
    id: string,
    body: GoogleScopeUpgradeRequest,
    actor: AuditActor,
  ): Promise<GoogleAuthUrlResponse> {
    const approvedByUserId = actor.userId;
    if (!approvedByUserId) {
      throw new ElsyncError('UNAUTHENTICATED', 'Требуется userId владельца', undefined, {
        status: 401,
      });
    }
    const redirectUri = validateGoogleRedirectUri(body.redirectUri);
    const { clientId } = await this.readOAuthCredentials(tenantId);

    const conn = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.oAuthConnection.findFirst({
        where: { id, tenantId, provider: 'google' },
      });
      if (!existing) {
        throw new ElsyncError(
          'GOOGLE_ACCOUNT_NOT_FOUND',
          'Подключение Google не найдено',
          { id },
          { status: 404 },
        );
      }
      const nowIso = new Date().toISOString();
      const prevUpgrades = z
        .array(ScopeUpgradeRecordSchema)
        .catch([])
        .parse(existing.scopeUpgrades);
      const nextUpgrades: ScopeUpgradeRecord[] = [
        ...prevUpgrades,
        {
          scope: body.scope,
          reason: body.reason,
          requestedAt: nowIso,
          approvedByUserId,
          approvedAt: nowIso,
        },
      ];
      const updated = await tx.oAuthConnection.update({
        where: { id: existing.id },
        data: { scopeUpgrades: nextUpgrades as unknown as Prisma.InputJsonValue },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'google.oauth.scope_upgrade',
          target: `oauth:${existing.id}`,
          details: { scope: body.scope, reason: body.reason, accountEmail: existing.accountEmail },
        },
        tx,
      );
      return updated;
    });

    const state = base64Url(randomBytes(24));
    const codeVerifier = base64Url(randomBytes(32));
    await this.savePendingState(state, {
      tenantId,
      codeVerifier,
      redirectUri,
      mode: 'scope_upgrade',
      accountRecordId: conn.id,
      expiresAtMs: Date.now() + STATE_TTL_SEC * 1000,
    });

    const url = new URL(GOOGLE_AUTH_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', GOOGLE_DRIVE_READONLY_SCOPE);
    url.searchParams.set('include_granted_scopes', 'true');
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('login_hint', conn.accountEmail);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
    url.searchParams.set('code_challenge_method', 'S256');

    return { authUrl: url.toString(), state, redirectUri };
  }

  async getPickerConfig(tenantId: string, accountId?: string): Promise<GooglePickerConfigResponse> {
    const email = accountId ? normalizeGoogleAccountId(accountId) : undefined;
    const conn = await this.prisma.oAuthConnection.findFirst({
      where: {
        tenantId,
        provider: 'google',
        ...(email !== undefined && { accountEmail: email }),
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!conn) {
      throw new ElsyncError(
        'GOOGLE_ACCOUNT_NOT_FOUND',
        'Подключённый Google-аккаунт не найден',
        { accountId },
        { status: 404 },
      );
    }

    const { clientId, pickerAppId, pickerDeveloperKey } = await this.readSettingsConfig(tenantId);
    const oauthToken = await this.getAccessTokenForConnection(tenantId, conn);

    return {
      clientId,
      appId: pickerAppId,
      developerKey: pickerDeveloperKey,
      oauthToken,
      accountEmail: conn.accountEmail,
    };
  }

  async getConnectionAndAccessToken(
    tenantId: string,
    accountIdOrEmail: string,
    options: { requireReadonly?: boolean } = {},
  ): Promise<{
    connectionId: string;
    accountEmail: string;
    scopes: string[];
    accessToken: string;
  }> {
    const email = normalizeGoogleAccountId(accountIdOrEmail);
    const conn = await this.prisma.oAuthConnection.findFirst({
      where: { tenantId, provider: 'google', accountEmail: email },
    });
    if (!conn) {
      throw new ElsyncError(
        'GOOGLE_ACCOUNT_NOT_FOUND',
        `Google-аккаунт ${email} не подключён`,
        { accountId: accountIdOrEmail },
        { status: 404 },
      );
    }

    this.assertDriveScope(conn.accountEmail, conn.scopes, options);
    const accessToken = await this.getAccessTokenForConnection(tenantId, conn);
    return {
      connectionId: conn.id,
      accountEmail: conn.accountEmail,
      scopes: conn.scopes,
      accessToken,
    };
  }

  assertDriveScope(
    accountEmail: string,
    scopes: readonly string[],
    options: { requireReadonly?: boolean } = {},
  ): void {
    const hasReadonly = scopes.includes(GOOGLE_DRIVE_READONLY_SCOPE);
    const hasDriveFile = scopes.includes(GOOGLE_DRIVE_FILE_SCOPE);
    if (options.requireReadonly && !hasReadonly) {
      throw new ElsyncError(
        'GOOGLE_DRIVE_SCOPE_INSUFFICIENT',
        `Аккаунт ${accountEmail} не имеет скоупа drive.readonly; требуется дозапрос прав`,
        {
          accountId: `google:${accountEmail}`,
          requiredScope: 'drive.readonly',
          currentScopes: [...scopes],
        },
        { status: 403 },
      );
    }
    if (!hasReadonly && !hasDriveFile) {
      throw new ElsyncError(
        'GOOGLE_DRIVE_SCOPE_INSUFFICIENT',
        `Аккаунт ${accountEmail} не имеет скоупа drive.file или drive.readonly; требуется дозапрос прав`,
        {
          accountId: `google:${accountEmail}`,
          requiredScope: 'drive.file',
          currentScopes: [...scopes],
        },
        { status: 403 },
      );
    }
  }

  private async getAccessTokenForConnection(
    tenantId: string,
    conn: { id: string; refreshSecretId: string; scopes: string[] },
  ): Promise<string> {
    const cacheKey = `${tenantId}:${conn.id}`;
    const cached = this.accessTokens.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now() + 30_000) {
      return cached.value.reveal();
    }

    const { clientId, clientSecret } = await this.readOAuthCredentials(tenantId);
    const refreshToken = await this.secrets.reveal(tenantId, conn.refreshSecretId);
    const refreshed = await this.transport.refreshAccessToken({
      refreshToken,
      clientId,
      clientSecret,
    });
    this.cacheAccessToken(tenantId, conn.id, refreshed.accessToken, refreshed.expiresInSec);
    return refreshed.accessToken;
  }

  private cacheAccessToken(
    tenantId: string,
    connectionId: string,
    token: string,
    expiresInSec: number,
  ): void {
    this.accessTokens.set(`${tenantId}:${connectionId}`, {
      value: new SecretValue(token),
      expiresAtMs: Date.now() + expiresInSec * 1000,
    });
  }

  private async readOAuthCredentials(
    tenantId: string,
  ): Promise<{ clientId: string; clientSecret: SecretValue }> {
    const cfg = await this.readSettingsConfig(tenantId);
    if (!cfg.clientSecret) {
      throw new ElsyncError(
        'GOOGLE_OAUTH_NOT_CONFIGURED',
        'Не задан google.oauth.clientSecret в настройках',
        undefined,
        { status: 400 },
      );
    }
    return { clientId: cfg.clientId, clientSecret: cfg.clientSecret };
  }

  private async readSettingsConfig(tenantId: string): Promise<{
    clientId: string;
    clientSecret: SecretValue | null;
    pickerAppId: string | null;
    pickerDeveloperKey: string | null;
  }> {
    const keys = [
      'google.oauth.clientId',
      'google.oauth.clientSecret',
      'google.picker.appId',
      'google.picker.developerKey',
    ] as const;

    const defs = await this.prisma.settingDefinition.findMany({
      where: { tenantId, key: { in: [...keys] } },
      include: { value: true },
    });
    const byKey = new Map(defs.map((d) => [d.key, d.value]));

    const strVal = (key: string, envName: string): string | null => {
      const raw = byKey.get(key)?.value;
      if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
      const envVal = process.env[envName]?.trim();
      return envVal && envVal !== '' ? envVal : null;
    };

    const clientId = strVal('google.oauth.clientId', 'GOOGLE_OAUTH_CLIENT_ID');
    if (!clientId) {
      throw new ElsyncError(
        'GOOGLE_OAUTH_NOT_CONFIGURED',
        'Не задан google.oauth.clientId в настройках',
        undefined,
        { status: 400 },
      );
    }

    const secretId = byKey.get('google.oauth.clientSecret')?.secretId ?? null;
    const envSecret = process.env['GOOGLE_OAUTH_CLIENT_SECRET']?.trim();
    const clientSecret = secretId
      ? await this.secrets.reveal(tenantId, secretId)
      : envSecret
        ? new SecretValue(envSecret)
        : null;

    return {
      clientId,
      clientSecret,
      pickerAppId: strVal('google.picker.appId', 'GOOGLE_PICKER_APP_ID'),
      pickerDeveloperKey: strVal('google.picker.developerKey', 'GOOGLE_PICKER_DEVELOPER_KEY'),
    };
  }

  private async savePendingState(state: string, payload: PendingOAuthState): Promise<void> {
    const client = this.redis.getClient();
    if (client) {
      await client.set(`oauth:google:state:${state}`, JSON.stringify(payload), 'EX', STATE_TTL_SEC);
      return;
    }
    this.pendingStates.set(state, payload);
  }

  private async consumePendingState(state: string): Promise<PendingOAuthState | null> {
    const client = this.redis.getClient();
    if (client) {
      const key = `oauth:google:state:${state}`;
      const raw = await client.get(key);
      await client.del(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PendingOAuthState;
      return parsed.expiresAtMs > Date.now() ? parsed : null;
    }
    const found = this.pendingStates.get(state) ?? null;
    this.pendingStates.delete(state);
    if (!found || found.expiresAtMs <= Date.now()) return null;
    return found;
  }
}

type OAuthRow = Prisma.OAuthConnectionGetPayload<{
  include: { refreshSecret: { select: typeof SECRET_META_SELECT } };
}>;

function toGoogleAccountView(row: OAuthRow): GoogleAccountView {
  const scopeUpgrades = z.array(ScopeUpgradeRecordSchema).catch([]).parse(row.scopeUpgrades);
  return {
    id: row.id,
    accountId: `google:${row.accountEmail}`,
    accountEmail: row.accountEmail,
    scopes: row.scopes,
    hasDriveReadonly: row.scopes.includes(GOOGLE_DRIVE_READONLY_SCOPE),
    refreshSecret: toSecretMeta(row.refreshSecret),
    scopeUpgrades,
    createdAt: row.createdAt.toISOString(),
  };
}
