import { describe, expect, it } from 'vitest';
import { REDACTED, SecretValue } from '../secrets/secret-value.js';
import { SecretScrubber } from './secret-scrubber.js';

const { scrubString, scrubValue, isSensitiveKey } = SecretScrubber;

describe('SecretScrubber.scrubString', () => {
  it.each([
    ['Anthropic', 'key sk-ant-api03-AbCdEf0123456789_xyz used', 'sk-ant-api03'],
    ['OpenAI', 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX', 'ABCDEFGHIJKLMNOP'],
    ['Google API key', 'AIzaSyA1234567890abcdefghijklmnopqrstu', 'AIzaSyA1234567890'],
    ['Google access token', 'ya29.a0AfH6SMBx-very-long-token', 'a0AfH6SMBx'],
    ['Google refresh token', 'refresh=1//0gAbCdEfGhIjKlMnOpQrStUv', '0gAbCdEfGhIjKl'],
    ['GitHub', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_abcdef'],
    ['Telegram', 'bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', 'AAHdqTcvCH1v'],
    ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpM', 'SflKxwRJ'],
    ['Bearer', 'Authorization: Bearer abc.def-ghi_jkl123', 'abc.def-ghi'],
    ['пароль в URL', 'postgresql://elsync:hunter2pass@postgres:5432/elsync', 'hunter2pass'],
    [
      'KEY=value',
      'ELSYNC_MASTER_KEY=AbCdEf0123456789+/xyz= POSTGRES_PASSWORD=p4ssw0rd',
      'p4ssw0rd',
    ],
    ['JSON-поле', '{"apiKey":"plain-provider-key","name":"A"}', 'plain-provider-key'],
    [
      'приватный ключ',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----',
      'MIIEvQIBADANBg',
    ],
  ])('%s', (_name, input, leaked) => {
    expect(scrubString(input)).not.toContain(leaked);
  });

  it('обычный текст и счётчики токенов не трогает', () => {
    const text = 'inputTokens: 1200, outputTokens: 30, secretId=0b0f6d0e, routine bw-photos';
    expect(scrubString(text)).toBe(text);
  });
});

describe('SecretScrubber.scrubValue', () => {
  it('редактирует поля по имени, SecretValue и бинарь, сохраняя остальное', () => {
    const input = {
      name: 'Anthropic',
      apiKey: 'plain-key-without-prefix',
      clientSecret: 'cs',
      secretValue: 'x',
      nested: { password: 'p', accessToken: 't', headers: { authorization: 'Basic Zm9vOmJhcg==' } },
      value: new SecretValue('plain-in-secret-value'),
      secretId: '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
      inputTokens: 10,
      ciphertext: Buffer.from('raw'),
      list: ['sk-ant-api03-in-array-0123456789'],
    };
    const out = JSON.stringify(scrubValue(input));
    for (const leaked of [
      'plain-key-without-prefix',
      'plain-in-secret-value',
      'Zm9vOmJhcg',
      'in-array',
    ]) {
      expect(out).not.toContain(leaked);
    }
    expect(scrubValue(input)).toMatchObject({
      name: 'Anthropic',
      apiKey: REDACTED,
      clientSecret: REDACTED,
      secretValue: REDACTED,
      nested: { password: REDACTED, accessToken: REDACTED },
      value: REDACTED,
      secretId: input.secretId,
      inputTokens: 10,
      ciphertext: REDACTED,
    });
  });

  it('ошибка: message и stack очищаются, циклы не ломают обход', () => {
    const error = new Error('connect failed postgresql://u:topsecretpw@db/x');
    const loop: Record<string, unknown> = { error };
    loop['self'] = loop;
    const out = JSON.stringify(scrubValue(loop));
    expect(out).not.toContain('topsecretpw');
    expect(out).toContain('[Circular]');
  });

  it.each([
    ['apiKey', true],
    ['api_key', true],
    ['x-api-key', true],
    ['refreshToken', true],
    ['set-cookie', true],
    ['ELSYNC_MASTER_KEY', true],
    ['secretId', false],
    ['refreshSecretId', false],
    ['tokenUsageId', false],
    ['outputTokens', false],
    ['last4', false],
  ])('isSensitiveKey(%s) = %s', (key, expected) => {
    expect(isSensitiveKey(key)).toBe(expected);
  });
});
