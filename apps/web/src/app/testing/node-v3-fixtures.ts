import {
  DeliveryReceiptSchema,
  NodeCatalogItemSchema,
  TriggerActivationSchema,
  webhookUrl,
  type DeliveryReceipt,
  type NodeCatalogItem,
  type NodeManifestInput,
  type TriggerActivation,
  type WebhookTriggerInfo,
} from '@elsync/shared';

/** Карточки V3-узлов для `/lab` (V3-04): все виды, exposure, порты If/Merge, квитанции доставки. */
export interface NodeCardFixture {
  item: NodeCatalogItem;
  activation?: TriggerActivation;
  receipt?: DeliveryReceipt;
}

const port = (name: string, ru: string, en: string) => ({ name, label: { ru, en } });
const MAIN = port('main', 'Основной', 'Main');
const SHA = '9c1185a5c5e9fc54612808977ee8f548b2258d31f3c0e7b8e1c2d3e4f5a6b7c8';

function card(
  manifest: NodeManifestInput,
  extra: { activation?: unknown; receipt?: unknown; status?: string } = {},
): NodeCardFixture {
  return {
    item: NodeCatalogItemSchema.parse({
      manifest,
      status: extra.status ?? 'PUBLISHED',
      origin: 'BUILTIN',
    }),
    ...(extra.activation !== undefined && {
      activation: TriggerActivationSchema.parse(extra.activation),
    }),
    ...(extra.receipt !== undefined && { receipt: DeliveryReceiptSchema.parse(extra.receipt) }),
  };
}

const base = {
  version: '1.0.0',
  configSchema: { type: 'object' },
};

export const NODE_CARDS: NodeCardFixture[] = [
  card(
    {
      ...base,
      key: 'gdrive.folder.trigger',
      kind: 'TRIGGER',
      name: { ru: 'Папка Google Drive', en: 'Google Drive folder' },
      description: { ru: 'Новые файлы в папке', en: 'New files in a folder' },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['image', 'file'],
      activationModes: ['poll', 'schedule', 'manual'],
    },
    { activation: { mode: 'poll', pollSec: 120 } },
  ),
  card(
    {
      ...base,
      key: 'webhook.http.trigger',
      kind: 'TRIGGER',
      name: { ru: 'Вебхук HTTP', en: 'HTTP webhook' },
      description: { ru: 'POST на /webhooks/…', en: 'POST to /webhooks/…' },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['json'],
      activationModes: ['webhook'],
    },
    { activation: { mode: 'webhook', method: 'POST', path: 'invoices/in' }, status: 'DEMO' },
  ),
  card({
    ...base,
    key: 'image.grayscale.action',
    kind: 'ACTION',
    name: { ru: 'Ч/б изображение', en: 'Grayscale image' },
    description: { ru: 'sharp: перевод в оттенки серого', en: 'sharp: convert to grayscale' },
    inputPorts: [MAIN],
    outputPorts: [MAIN],
    inputKinds: ['image'],
    outputKinds: ['image'],
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    exposure: { asMcp: true, asApi: true, visibility: 'marketplace', scopes: ['images:write'] },
  }),
  card({
    ...base,
    key: 'llm.transform.action',
    kind: 'ACTION',
    name: { ru: 'LLM-преобразование', en: 'LLM transform' },
    description: { ru: 'Structured Output по промпту', en: 'Structured Output by prompt' },
    inputPorts: [MAIN],
    outputPorts: [MAIN],
    inputKinds: ['text', 'json'],
    outputKinds: ['json'],
    executionModel: 'async_job',
  }),
  card({
    ...base,
    key: 'flow.if.action',
    kind: 'ACTION',
    name: { ru: 'Условие (If)', en: 'Condition (If)' },
    description: { ru: 'Ветвление items по условию', en: 'Route items by condition' },
    inputPorts: [MAIN],
    outputPorts: [port('true', 'Да', 'True'), port('false', 'Нет', 'False')],
    inputKinds: ['json'],
    outputKinds: ['json'],
  }),
  card({
    ...base,
    key: 'flow.merge.action',
    kind: 'ACTION',
    name: { ru: 'Слияние (Merge)', en: 'Merge' },
    description: { ru: 'Join двух веток по rootItemId', en: 'Join two branches by rootItemId' },
    inputPorts: [port('0', 'Вход 1', 'Input 1'), port('1', 'Вход 2', 'Input 2')],
    outputPorts: [MAIN],
    inputKinds: ['json', 'image'],
    outputKinds: ['json'],
  }),
  card(
    {
      ...base,
      key: 'gdrive.folder.destination',
      kind: 'DESTINATION',
      name: { ru: 'Папка Google Drive', en: 'Google Drive folder' },
      description: { ru: 'Загрузка с проверкой SHA-256', en: 'Upload with SHA-256 check' },
      inputPorts: [MAIN],
      outputPorts: [],
      inputKinds: ['image', 'file'],
      outputKinds: [],
    },
    {
      receipt: {
        itemId: '01937a5e-e003-7000-8000-00000000e003',
        ref: 'gdrive:1ZxQ-mock-file',
        sha256: SHA,
        verified: true,
        provider: 'gdrive',
        deliveredAt: '2026-12-01T09:00:05.000Z',
      },
    },
  ),
  card(
    {
      ...base,
      key: 'local.folder.destination',
      kind: 'DESTINATION',
      name: { ru: 'Локальная папка', en: 'Local folder' },
      description: { ru: 'Запись в папку устройства', en: 'Write to a device folder' },
      inputPorts: [MAIN],
      outputPorts: [],
      inputKinds: ['file'],
      outputKinds: [],
    },
    {
      receipt: {
        itemId: '01937a5e-e004-7000-8000-00000000e004',
        ref: '/Users/owner/Pictures/BW/IMG_0412-bw.jpg',
        verified: false,
        provider: 'local',
        deliveredAt: '2026-12-01T09:00:06.000Z',
      },
    },
  ),
  card(
    {
      ...base,
      key: 'ui.notify.delivery',
      kind: 'DESTINATION',
      name: { ru: 'Уведомление в UI', en: 'UI notification' },
      description: { ru: 'Тост и карточка в пульте', en: 'Toast and console card' },
      inputPorts: [MAIN],
      outputPorts: [],
      inputKinds: ['text', 'alert'],
      outputKinds: [],
    },
    {
      receipt: {
        itemId: '01937a5e-e001-7000-8000-00000000e001',
        ref: 'toast:01937a5e',
        verified: true,
        provider: 'ui',
        deliveredAt: '2026-12-01T09:00:07.000Z',
      },
    },
  ),
];

/** V3-15: триггеры графа для `/lab` (вебхук, расписание, чат-команда, заглушки мессенджеров). */
export const TRIGGER_V3_CARDS: NodeCardFixture[] = [
  card(
    {
      ...base,
      key: 'webhook.http.trigger',
      kind: 'TRIGGER',
      name: { ru: 'Вебхук (HTTP)', en: 'Webhook (HTTP)' },
      description: {
        ru: 'Запуск сценария по POST/GET /webhooks/:namespace/:path',
        en: 'Starts the workflow on POST/GET /webhooks/:namespace/:path',
      },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['json'],
      activationModes: ['webhook'],
    },
    { activation: { mode: 'webhook', method: 'POST', path: 'orders/new' } },
  ),
  card(
    {
      ...base,
      key: 'schedule.cron.trigger',
      kind: 'TRIGGER',
      name: { ru: 'Расписание (cron)', en: 'Schedule (cron)' },
      description: {
        ru: 'BullMQ repeatable по cron-выражению',
        en: 'BullMQ repeatable by cron expression',
      },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['json'],
      activationModes: ['manual', 'schedule'],
    },
    { activation: { mode: 'schedule', cron: '0 9 * * *', tz: 'Europe/Kiev' } },
  ),
  card(
    {
      ...base,
      key: 'chat.command.trigger',
      kind: 'TRIGGER',
      name: { ru: 'Команда чата', en: 'Chat command' },
      description: {
        ru: 'Запуск по /cmd args из ленты пульта',
        en: 'Starts on /cmd args from the command feed',
      },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['json'],
      activationModes: ['chat_command'],
    },
    { activation: { mode: 'chat_command', command: '/photos-bw' } },
  ),
  card(
    {
      version: '0.1.0',
      configSchema: { type: 'object' },
      key: 'whatsapp.baileys.trigger',
      kind: 'TRIGGER',
      name: { ru: 'WhatsApp (Baileys)', en: 'WhatsApp (Baileys)' },
      description: {
        ru: 'Событийный контракт (подключается в Фазе 3)',
        en: 'Event trigger contract (connected in Phase 3)',
      },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['json', 'text'],
      activationModes: ['event'],
    },
    { activation: { mode: 'event', channel: 'whatsapp' }, status: 'DEMO' },
  ),
  card(
    {
      version: '0.1.0',
      configSchema: { type: 'object' },
      key: 'telegram.teleproto.trigger',
      kind: 'TRIGGER',
      name: { ru: 'Telegram (teleproto)', en: 'Telegram (teleproto)' },
      description: {
        ru: 'Событийный контракт (подключается в Фазе 3)',
        en: 'Event trigger contract (connected in Phase 3)',
      },
      inputPorts: [],
      outputPorts: [MAIN],
      inputKinds: [],
      outputKinds: ['json', 'text'],
      activationModes: ['event'],
    },
    { activation: { mode: 'event', channel: 'telegram' }, status: 'DEMO' },
  ),
];

export const MOCK_WEBHOOK_INFO: WebhookTriggerInfo = {
  workflowId: '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
  nodeId: '01937a5e-0001-7000-8000-000000000001',
  namespace: 'default',
  path: 'orders/new',
  method: 'POST',
  url: webhookUrl('http://127.0.0.1:3000', 'default', 'orders/new'),
  hasToken: true,
  respond: 'immediately',
  hmac: false,
  published: true,
};
