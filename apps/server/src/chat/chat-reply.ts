import {
  ConsoleSettingsSectionSchema,
  DraftPromptSchema,
  WorkExecutionPromptSchema,
  type ConsoleScreen,
  type DraftPrompt,
  type WorkExecutionPrompt,
} from '@elsync/shared';
import { z } from 'zod';
import { ElsyncError } from '../common/elsync-error.js';

/** Разобранный ответ ассистента Read-Only чата. */
export interface AssistantReply {
  reply: string;
  draftPrompt?: DraftPrompt;
  /** Режим `/work`: список задач и готовый промпт на исполнение в новом git worktree. */
  workPrompt?: WorkExecutionPrompt;
  /** V3-11a: экран пульта-«телефона», который предлагает ассистент. */
  screen?: ConsoleScreen;
}

const StructuredReplySchema = z.object({
  reply: z.string().min(1),
  draftPrompt: z.unknown().optional(),
  workPrompt: z.unknown().optional(),
  openScreen: z.unknown().optional(),
});

/** Ассистенту разрешено предлагать только экраны настроек (без id сущностей из ответа модели). */
const AssistantScreenSchema = z.strictObject({
  kind: z.literal('settings'),
  section: ConsoleSettingsSectionSchema,
});

export function extractChatAssistantReply(data: unknown, rawText: string): AssistantReply {
  const candidate = data ?? tryJson(rawText);
  const parsed = StructuredReplySchema.safeParse(candidate);
  if (parsed.success) {
    let validDraft: DraftPrompt | undefined;
    if (parsed.data.draftPrompt !== undefined && parsed.data.draftPrompt !== null) {
      const dp = DraftPromptSchema.safeParse(parsed.data.draftPrompt);
      if (!dp.success) {
        throw new ElsyncError(
          'CHAT_DRAFT_PROMPT_INVALID',
          'Модель вернула невалидный draftPrompt',
          { issues: dp.error.issues },
          { status: 502 },
        );
      }
      validDraft = dp.data;
    }
    // openScreen — необязательная подсказка UI: невалидная не ломает ответ, экран просто не
    // предлагается (в отличие от draftPrompt, который пользователь применяет как данные).
    const screen = AssistantScreenSchema.safeParse(parsed.data.openScreen);
    const workPrompt = WorkExecutionPromptSchema.safeParse(parsed.data.workPrompt);
    return {
      reply: parsed.data.reply,
      ...(validDraft !== undefined && { draftPrompt: validDraft }),
      ...(workPrompt.success && { workPrompt: workPrompt.data }),
      ...(screen.success && { screen: screen.data }),
    };
  }
  return { reply: rawText.trim() || 'Готово' };
}

function tryJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
    if (!fenced?.[1]) return undefined;
    try {
      return JSON.parse(fenced[1]);
    } catch {
      return undefined;
    }
  }
}
