import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SettingDefinitionSchema, type SettingDefinition } from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';

/** Каталог декларативных настроек относительно корня репозитория (§2.1). */
export const SETTING_DEFINITIONS_DIR = 'config/settings/definitions';

/**
 * Читает `<dir>/*.json` и валидирует контрактом `SettingDefinition`. Имя файла обязано совпадать
 * с ключом (`define_setting` пишет `<key>.json`, §10.3) — так одна настройка не живёт в двух файлах.
 */
export async function loadSettingDefinitions(dir: string): Promise<SettingDefinition[]> {
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort();
  const definitions: SettingDefinition[] = [];
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(join(dir, file), 'utf8'));
    } catch (error) {
      throw new ElsyncError('SETTING_DEFINITION_INVALID', `${file}: невалидный JSON`, {
        file,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    const parsed = SettingDefinitionSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ElsyncError(
        'SETTING_DEFINITION_INVALID',
        `${file}: не соответствует SettingDefinition`,
        {
          file,
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      );
    }
    if (file !== `${parsed.data.key}.json`) {
      throw new ElsyncError(
        'SETTING_DEFINITION_INVALID',
        `${file}: имя файла должно быть ${parsed.data.key}.json`,
        {
          file,
          key: parsed.data.key,
        },
      );
    }
    definitions.push(parsed.data);
  }
  return definitions;
}
