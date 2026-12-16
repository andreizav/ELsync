import { JsonSchemaSchema, ModelRefSchema } from '@elsync/shared';
import { z } from 'zod';
import { defineElement } from '../../define-node.js';

export const llmTransform = defineElement({
  key: 'llm.transform.action',
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Обработка ИИ', en: 'LLM transform' },
  description: {
    ru: 'Преобразует текст/JSON через LlmGateway: Structured Outputs, входные данные — в external_data.',
    en: 'Transforms text/JSON via LlmGateway: Structured Outputs, input wrapped in external_data.',
  },
  inputKinds: ['text', 'json'],
  outputKinds: ['text', 'json'],
  exposure: { api: true, mcp: true },
  config: z.strictObject({
    instructions: z.string().min(1).max(20_000).describe('Что сделать с входными данными'),
    outputSchema: JsonSchemaSchema.optional().describe('JSON Schema ответа; без неё — текст'),
    primaryModel: ModelRefSchema.optional().describe('Основная модель шага (Primary Model)'),
    fallbackModels: z
      .array(ModelRefSchema)
      .optional()
      .describe('Резервная цепочка моделей (Fallback Models)'),
  }),
});
