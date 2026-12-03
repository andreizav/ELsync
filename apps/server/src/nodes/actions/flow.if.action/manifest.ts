import {
  FLOW_IF_INPUT_PORTS,
  FLOW_IF_KEY,
  FLOW_IF_OUTPUT_PORTS,
  FlowIfConfigSchema,
  PayloadKindSchema,
} from '@elsync/shared';
import { defineElement } from '../../define-node.js';

/** If (V3-14): маршрутизирует каждый item на порт `true` или `false`; данные не меняет. */
export const flowIf = defineElement({
  key: FLOW_IF_KEY,
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Условие (If)', en: 'If' },
  description: {
    ru: 'Ветвление: items, прошедшие условия (И/ИЛИ), уходят в «Да», остальные — в «Нет».',
    en: 'Branching: items matching the conditions (AND/OR) go to “True”, the rest to “False”.',
  },
  inputKinds: [...PayloadKindSchema.options],
  outputKinds: [...PayloadKindSchema.options],
  inputPorts: [...FLOW_IF_INPUT_PORTS],
  outputPorts: [...FLOW_IF_OUTPUT_PORTS],
  // Узел графа: вне графа (API/MCP) не вызывается
  exposure: { api: false, mcp: false },
  config: FlowIfConfigSchema,
});
