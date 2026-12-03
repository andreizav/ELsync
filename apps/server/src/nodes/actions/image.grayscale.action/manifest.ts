import { z } from 'zod';
import { NameTemplateField } from '../../config-fields.js';
import { defineElement } from '../../define-node.js';

export const imageGrayscale = defineElement({
  key: 'image.grayscale.action',
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Ч/б изображение', en: 'Grayscale image' },
  description: {
    ru: 'Переводит изображение в оттенки серого локально через sharp; ИИ-провайдер — задел.',
    en: 'Converts an image to grayscale locally with sharp; AI provider is reserved.',
  },
  inputKinds: ['image'],
  outputKinds: ['image'],
  exposure: { api: true, mcp: true },
  config: z.strictObject({
    provider: z
      .enum(['local', 'ai'])
      .default('local')
      .describe('local — sharp; ai — провайдер изображений (задел)'),
    nameTemplate: NameTemplateField.default('{name}_bw{ext}'),
  }),
});
