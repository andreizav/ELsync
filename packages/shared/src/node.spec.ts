import { describe, expect, it } from 'vitest';
import {
  NODE_EXPOSURE_CLOSED,
  NodeCatalogItemSchema,
  NodeKeySchema,
  NodeManifestSchema,
  elementKindFromNodeKind,
  nodeKindFromElementKind,
  nodeKindOfKey,
  nodeMcpToolName,
  nodeToolName,
  resolveNodeKey,
  canonicalNodeKey,
  guessElementKind,
  nodeMcpToolNames,
  type NodeManifestInput,
} from './node.js';

const port = (name: string) => ({ name, label: { ru: name, en: name } });

const action: NodeManifestInput = {
  key: 'image.grayscale.action',
  version: '1.0.0',
  kind: 'ACTION',
  name: { ru: 'Ч/б', en: 'Grayscale' },
  description: { ru: 'Ч/б изображение', en: 'Grayscale image' },
  inputPorts: [port('main')],
  outputPorts: [port('main')],
  inputKinds: ['image'],
  outputKinds: ['image'],
  configSchema: { type: 'object' },
};

const trigger: NodeManifestInput = {
  ...action,
  key: 'gdrive.folder.trigger',
  kind: 'TRIGGER',
  inputPorts: [],
  inputKinds: [],
  activationModes: ['poll', 'schedule', 'manual'],
};

const destination: NodeManifestInput = {
  ...action,
  key: 'ui.notify.delivery',
  kind: 'DESTINATION',
  outputPorts: [],
  outputKinds: [],
};

describe('NodeManifest V3', () => {
  it('exposure по умолчанию закрыт, executionModel — sync', () => {
    const m = NodeManifestSchema.parse(action);
    expect(m.exposure).toEqual(NODE_EXPOSURE_CLOSED);
    expect(m.executionModel).toBe('sync');
    expect(nodeToolName(m)).toBeNull();
  });

  it('Action в MCP: имя инструмента по умолчанию и явное', () => {
    const m = NodeManifestSchema.parse({ ...action, exposure: { asMcp: true, asApi: true } });
    expect(m.exposure).toMatchObject({ visibility: 'private', scopes: [] });
    expect(nodeToolName(m)).toBe('node__image_grayscale_action');
    const named = NodeManifestSchema.parse({
      ...action,
      exposure: { asMcp: true, mcpToolName: 'bw', visibility: 'marketplace' },
    });
    expect(nodeToolName(named)).toBe('bw');
  });

  it('TRIGGER и DESTINATION валидны; If и Merge — мультипортовые Actions', () => {
    expect(() => NodeManifestSchema.parse(trigger)).not.toThrow();
    expect(() => NodeManifestSchema.parse(destination)).not.toThrow();
    const ifNode = NodeManifestSchema.parse({
      ...action,
      key: 'flow.if.action',
      inputKinds: ['json'],
      outputKinds: ['json'],
      outputPorts: [port('true'), port('false')],
    });
    expect(ifNode.outputPorts.map((p) => p.name)).toEqual(['true', 'false']);
    const merge = NodeManifestSchema.parse({
      ...action,
      key: 'flow.merge.action',
      inputPorts: [port('0'), port('1')],
    });
    expect(merge.inputPorts).toHaveLength(2);
  });

  it.each<[string, Partial<NodeManifestInput>, string]>([
    ['суффикс ≠ вид', { key: 'image.grayscale.trigger' }, 'key'],
    ['TRIGGER со входом', { ...trigger, inputPorts: [port('main')] }, 'inputPorts'],
    ['DESTINATION с выходом', { ...destination, outputPorts: [port('main')] }, 'outputPorts'],
    ['ACTION без входа', { inputPorts: [] }, 'inputPorts'],
    ['повтор портов', { outputPorts: [port('a'), port('a')] }, 'outputPorts'],
    ['exposure у TRIGGER', { ...trigger, exposure: { asApi: true } }, 'exposure'],
    ['inputSchema у DESTINATION', { ...destination, inputSchema: {} }, 'inputSchema'],
    ['activationModes у ACTION', { activationModes: ['manual'] }, 'activationModes'],
    ['mcpToolName без asMcp', { exposure: { mcpToolName: 'x' } }, 'exposure'],
  ])('отклоняет: %s', (_name, patch, path) => {
    const result = NodeManifestSchema.safeParse({ ...action, ...patch });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path[0])).toContain(path);
  });

  it('каталог узлов', () => {
    expect(
      NodeCatalogItemSchema.parse({ manifest: action, status: 'PUBLISHED', origin: 'BUILTIN' })
        .manifest.key,
    ).toBe('image.grayscale.action');
  });
});

describe('ключи узлов V2 → V3', () => {
  it('ключ V3 с суффиксом вида', () => {
    expect(NodeKeySchema.safeParse('flow.if.action').success).toBe(true);
    expect(NodeKeySchema.safeParse('image.grayscale').success).toBe(false);
    expect(nodeKindOfKey('ui.notify.delivery')).toBe('DESTINATION');
    expect(nodeKindOfKey('image.grayscale')).toBeNull();
  });

  it.each([
    ['local.folder.source', 'local.folder.trigger'],
    ['gdrive.folder.source', 'gdrive.folder.trigger'],
    ['image.grayscale', 'image.grayscale.action'],
    ['llm.transform', 'llm.transform.action'],
    ['local.folder.receiver', 'local.folder.destination'],
    ['gdrive.folder.receiver', 'gdrive.folder.destination'],
    ['ui.notify.receiver', 'ui.notify.delivery'],
    ['telegram.bot.source', 'telegram.bot.trigger'],
    ['pdf.ocr', 'pdf.ocr.action'],
    ['flow.if.action', 'flow.if.action'],
  ])('%s → %s', (from, to) => {
    expect(resolveNodeKey(from)).toBe(to);
  });

  it('вид V2 ↔ V3', () => {
    expect(nodeKindFromElementKind('MANIPULATOR')).toBe('ACTION');
    expect(elementKindFromNodeKind('DESTINATION')).toBe('RECEIVER');
    expect(resolveNodeKey('custom.thing', 'SOURCE')).toBe('custom.thing.trigger');
    expect(nodeMcpToolName('flow.if-x.action')).toBe('node__flow_if_x_action');
  });
});

describe('V3-06: каноничные ключи и имена MCP-инструментов', () => {
  it('canonicalNodeKey: V2-алиас → V3, остальные ключи без изменений', () => {
    expect(canonicalNodeKey('image.grayscale')).toBe('image.grayscale.action');
    expect(canonicalNodeKey('ui.notify.receiver')).toBe('ui.notify.delivery');
    expect(canonicalNodeKey('image.grayscale.action')).toBe('image.grayscale.action');
    // Сгенерированный V2-узел вне таблицы не угадывается — ищется в каталоге как есть.
    expect(canonicalNodeKey('custom.thing')).toBe('custom.thing');
  });

  it('nodeMcpToolNames: node__ основное + переходные element__ (V3 и V2)', () => {
    expect(nodeMcpToolNames('image.grayscale.action')).toEqual([
      'node__image_grayscale_action',
      'element__image_grayscale_action',
      'element__image_grayscale',
    ]);
    expect(nodeMcpToolNames('image.grayscale')[0]).toBe('node__image_grayscale_action');
  });

  it('guessElementKind понимает суффиксы V3', () => {
    expect(guessElementKind('local.folder.trigger')).toBe('SOURCE');
    expect(guessElementKind('gdrive.folder.destination')).toBe('RECEIVER');
    expect(guessElementKind('ui.notify.delivery')).toBe('RECEIVER');
    expect(guessElementKind('image.grayscale.action')).toBe('MANIPULATOR');
  });
});
