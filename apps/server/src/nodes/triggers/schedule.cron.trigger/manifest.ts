import { z } from 'zod';
import { defineElement } from '../../define-node.js';

/** Расписание (V3-15): BullMQ repeatable job по `activation.cron`/`tz`; item `{ firedAt }`. */
export const scheduleCronTrigger = defineElement({
  key: 'schedule.cron.trigger',
  version: '1.0.0',
  kind: 'SOURCE',
  name: { ru: 'Расписание (cron)', en: 'Schedule (cron)' },
  description: {
    ru: 'Запуск по cron-выражению; на выходе — один item с моментом срабатывания.',
    en: 'Runs on a cron expression; emits one item with the firing time.',
  },
  inputKinds: [],
  outputKinds: ['json'],
  activationModes: ['manual', 'schedule'],
  config: z.strictObject({}),
});
