import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ElementManifestSchema } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { BUILTIN_ELEMENTS } from './index.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

describe('BUILTIN_ELEMENTS', () => {
  it('содержит ровно встроенные элементы §10.7', () => {
    expect(BUILTIN_ELEMENTS.map((e) => e.manifest.key).sort()).toEqual(
      [
        'gdrive.folder.receiver',
        'gdrive.folder.source',
        'image.grayscale',
        'llm.transform',
        'local.folder.receiver',
        'local.folder.source',
        'ui.notify.receiver',
      ].sort(),
    );
  });

  it.each(BUILTIN_ELEMENTS.map((e) => [e.manifest.key, e] as const))(
    '%s: манифест валиден, путь реализации существует',
    (_key, element) => {
      expect(ElementManifestSchema.parse(element.manifest)).toEqual(element.manifest);
      expect(element.implementationPath).toMatch(
        /^apps\/server\/src\/elements\/(source|manipulator|receiver)\/[a-z.-]+\/$/,
      );
      expect(existsSync(`${repoRoot}${element.implementationPath}manifest.ts`)).toBe(true);
      expect(element.manifest.configSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
    },
  );

  it('configSchema отражает Zod-схему настроек (поле с default необязательно)', () => {
    const grayscale = BUILTIN_ELEMENTS.find((e) => e.manifest.key === 'image.grayscale');
    expect(grayscale?.manifest.configSchema).toMatchObject({
      properties: { provider: { enum: ['local', 'ai'], default: 'local' } },
    });
    expect(
      (grayscale?.manifest.configSchema as { required?: string[] }).required ?? [],
    ).not.toContain('provider');
    expect(grayscale?.config.parse({})).toEqual({
      provider: 'local',
      nameTemplate: '{name}_bw{ext}',
    });
  });
});
