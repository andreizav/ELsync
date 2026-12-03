import {
  FLOW_MERGE_INPUT_PORTS,
  FLOW_MERGE_KEY,
  FLOW_MERGE_OUTPUT_PORTS,
  FlowMergeConfigSchema,
  PayloadKindSchema,
} from '@elsync/shared';
import { defineElement } from '../../define-node.js';

/** Merge (V3-14): сливает входы `0/1` одного root item в выход `main`. */
export const flowMerge = defineElement({
  key: FLOW_MERGE_KEY,
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Слияние (Merge)', en: 'Merge' },
  description: {
    ru: 'Слияние веток: подряд (append), только при всех входах (wait_all) или парами по корневому item (merge_by_root).',
    en: 'Joins branches: append, only when all inputs arrived (wait_all) or pairwise by root item (merge_by_root).',
  },
  inputKinds: [...PayloadKindSchema.options],
  outputKinds: [...PayloadKindSchema.options],
  inputPorts: [...FLOW_MERGE_INPUT_PORTS],
  outputPorts: [...FLOW_MERGE_OUTPUT_PORTS],
  exposure: { api: false, mcp: false },
  config: FlowMergeConfigSchema,
});
