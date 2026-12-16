import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ElementManifestSchema,
  elementExposure,
  nodeKindOfKey,
  nodeManifestFromElement,
} from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineElement } from './define-node.js';
import { BUILTIN_ELEMENTS } from './index.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

describe('BUILTIN_ELEMENTS', () => {
  it('содержит ровно встроенные элементы §10.7', () => {
    expect(BUILTIN_ELEMENTS.map((e) => e.manifest.key).sort()).toEqual(
      [
        'chat.command.trigger',
        'code.quickjs.action',
        'flow.if.action',
        'flow.merge.action',
        'schedule.cron.trigger',
        'telegram.teleproto.trigger',
        'webhook.http.trigger',
        'whatsapp.baileys.trigger',
        'gdrive.folder.destination',
        'gdrive.folder.trigger',
        'image.grayscale.action',
        'llm.transform.action',
        'text.translate.action',
        'local.folder.destination',
        'local.folder.trigger',
        'ui.notify.delivery',
      ].sort(),
    );
  });

  it.each(BUILTIN_ELEMENTS.map((e) => [e.manifest.key, e] as const))(
    '%s: манифест валиден, путь реализации существует',
    (_key, element) => {
      expect(ElementManifestSchema.parse(element.manifest)).toEqual(element.manifest);
      expect(element.implementationPath).toMatch(
        /^apps\/server\/src\/nodes\/(triggers|actions|destinations)\/[a-z.-]+\/$/,
      );
      expect(existsSync(`${repoRoot}${element.implementationPath}manifest.ts`)).toBe(true);
      expect(element.manifest.configSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
    },
  );

  it('V3-06: ключи V3, каталог V3 строится из каждого манифеста (вид по суффиксу ключа)', () => {
    for (const { manifest } of BUILTIN_ELEMENTS) {
      const v3 = nodeManifestFromElement(manifest);
      expect(v3.key, manifest.key).toBe(manifest.key);
      expect(nodeKindOfKey(manifest.key), manifest.key).toBe(v3.kind);
    }
  });

  it('configSchema отражает Zod-схему настроек (поле с default необязательно)', () => {
    const grayscale = BUILTIN_ELEMENTS.find((e) => e.manifest.key === 'image.grayscale.action');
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
    // V3-14/V3-16: узлы управления потоком (If/Merge) и код-шаг (QuickJS) закрыты для API/MCP по умолчанию
    const graphOnly = new Set(['flow.if.action', 'flow.merge.action', 'code.quickjs.action']);
    for (const { manifest } of BUILTIN_ELEMENTS) {
      const exposed = manifest.kind === 'MANIPULATOR' && !graphOnly.has(manifest.key);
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
