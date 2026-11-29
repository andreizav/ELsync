import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SETTING_DEFINITIONS_DIR, loadSettingDefinitions } from './setting-definitions.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

describe('loadSettingDefinitions', () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('встроенные определения репозитория валидны и секрет OAuth — type secret', async () => {
    const defs = await loadSettingDefinitions(`${repoRoot}${SETTING_DEFINITIONS_DIR}`);
    expect(defs.length).toBeGreaterThan(0);
    expect(defs.every((d) => d.origin === 'BUILTIN')).toBe(true);
    expect(defs.find((d) => d.key === 'google.oauth.clientSecret')?.type).toBe('secret');
  });

  async function withFile(name: string, content: string): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), 'elsync-settings-'));
    await writeFile(join(dir, name), content);
    return dir;
  }

  const valid = {
    key: 'telegram.botToken',
    group: 'messengers',
    label: { ru: 'Токен', en: 'Token' },
    type: 'secret',
    required: true,
    origin: 'GENERATED',
  };

  it('читает GENERATED-определение', async () => {
    const defs = await loadSettingDefinitions(
      await withFile('telegram.botToken.json', JSON.stringify(valid)),
    );
    expect(defs).toEqual([valid]);
  });

  it.each([
    ['невалидный JSON', 'telegram.botToken.json', '{ key: '],
    [
      'нарушение контракта',
      'telegram.botToken.json',
      JSON.stringify({ ...valid, type: 'password' }),
    ],
    ['имя файла ≠ key', 'telegram.json', JSON.stringify(valid)],
  ])('%s → SETTING_DEFINITION_INVALID', async (_name, file, content) => {
    await expect(loadSettingDefinitions(await withFile(file, content))).rejects.toMatchObject({
      code: 'SETTING_DEFINITION_INVALID',
    });
  });
});
