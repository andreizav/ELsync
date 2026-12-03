import { CodeQuickJsConfigSchema, PayloadKindSchema } from '@elsync/shared';
import { defineElement } from '../../define-node.js';

/** QuickJS Action (V3-16, spec §6): пользовательский JS в изолированной песочнице WASM. */
export const codeQuickJs = defineElement({
  key: 'code.quickjs.action',
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Код (QuickJS)', en: 'Code (QuickJS)' },
  description: {
    ru: 'Выполнение JavaScript над items[].json в изолированной песочнице QuickJS/WASM (≤ 128 МБ, ≤ 30 с).',
    en: 'Runs JavaScript over items[].json inside an isolated QuickJS/WASM sandbox (≤ 128 MB, ≤ 30 s).',
  },
  inputKinds: [...PayloadKindSchema.options],
  outputKinds: ['json'],
  // Вне графа не публикуется по умолчанию (V3: всё opt-in)
  exposure: { api: false, mcp: false },
  config: CodeQuickJsConfigSchema,
});
