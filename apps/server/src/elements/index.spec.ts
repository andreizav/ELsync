import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ElementManifestSchema, elementExposure } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineElement } from './define-element.js';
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

  it('встроенные манипуляторы имеют явный exposure для API и MCP, источники и приёмники — нет', () => {
    for (const { manifest } of BUILTIN_ELEMENTS) {
      const exposed = manifest.kind === 'MANIPULATOR';
      expect(elementExposure(manifest), manifest.key).toEqual({
        api: exposed,
        mcp: exposed,
        scopes: [],
      });
    }
  });

  it('defineElement генерирует inputSchema/outputSchema из Zod', () => {
    const element = defineElement({
      key: 'text.upper',
      version: '1.0.0',
      kind: 'MANIPULATOR',
      name: { ru: 'Верхний регистр', en: 'Upper case' },
      description: { ru: 'Тест', en: 'Test' },
      inputKinds: ['text'],
      outputKinds: ['text'],
      config: z.strictObject({}),
      input: z.strictObject({ kind: z.literal('text'), data: z.string() }),
      output: z.string(),
      exposure: { api: true, mcp: false },
    });
    expect(element.manifest.inputSchema).toMatchObject({
      type: 'object',
      properties: { kind: { const: 'text' }, data: { type: 'string' } },
    });
    expect(element.manifest.outputSchema).toMatchObject({ type: 'string' });
    expect(elementExposure(element.manifest)).toEqual({ api: true, mcp: false, scopes: [] });
  });
});
