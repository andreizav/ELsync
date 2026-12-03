import type { INodeExecutionData } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import type { ElementContext } from '../../node-handler.js';
import { createFlowMergeHandler } from '../flow.merge.action/handler.js';
import { flowMerge } from '../flow.merge.action/manifest.js';
import { createFlowIfHandler } from './handler.js';
import { flowIf } from './manifest.js';

const ctx = (config: unknown) => ({ node: { config } }) as unknown as ElementContext;
const items: INodeExecutionData[] = [{ json: { total: 500 } }, { json: { total: 50 } }];

describe('flow.if.action / flow.merge.action (V3-14)', () => {
  it('манифесты: точные порты If true/false и Merge 0/1 → main, закрыты для API/MCP', () => {
    expect(flowIf.manifest.inputPorts?.map((p) => p.name)).toEqual(['main']);
    expect(flowIf.manifest.outputPorts?.map((p) => [p.name, p.label])).toEqual([
      ['true', { ru: 'Да', en: 'True' }],
      ['false', { ru: 'Нет', en: 'False' }],
    ]);
    expect(flowMerge.manifest.inputPorts?.map((p) => [p.name, p.label])).toEqual([
      ['0', { ru: 'Вход 1', en: 'Input 1' }],
      ['1', { ru: 'Вход 2', en: 'Input 2' }],
    ]);
    expect(flowMerge.manifest.outputPorts?.map((p) => p.name)).toEqual(['main']);
    expect(flowIf.manifest.exposure).toMatchObject({ api: false, mcp: false });
  });

  it('If маршрутизирует items по условию', async () => {
    const out = await createFlowIfHandler().execute(
      [items],
      ctx({ conditions: [{ field: 'total', operator: 'gte', value: 100 }] }),
    );
    expect(out.map((port) => port.map((i) => i.json['total']))).toEqual([[500], [50]]);
  });

  it('If с битым конфигом — ELEMENT_CONFIG_INVALID, а не тихий пропуск', async () => {
    await expect(createFlowIfHandler().execute([items], ctx({ conditions: [] }))).rejects.toThrow(
      /If/,
    );
  });

  it('Merge append по умолчанию: один выход main', async () => {
    const out = await createFlowMergeHandler().execute([items, []], ctx({}));
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(2);
  });
});
