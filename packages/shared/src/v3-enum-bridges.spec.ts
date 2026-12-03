import { describe, expect, it } from 'vitest';
import { WorktreeKindSchema, worktreeKindFromV3, worktreeKindToV3 } from './agent.js';
import { ChatScopeTypeSchema, chatScopeTypeFromV3, chatScopeTypeToV3 } from './chat.js';
import { TriggerTypeSchema, triggerTypeFromV3, triggerTypeToV3 } from './common.js';
import { McpTokenKindSchema, mcpTokenKindFromV3, mcpTokenKindToV3 } from './mcp.js';

/** 🔒 V3-05: enum БД уже V3, API — V2 до V3-07/08; мосты обязаны быть взаимно обратными. */
describe('мосты enum V2 ↔ V3 (V3-05)', () => {
  it('круговое преобразование V2 → V3 → V2 без потерь', () => {
    for (const k of WorktreeKindSchema.options)
      expect(worktreeKindFromV3(worktreeKindToV3(k))).toBe(k);
    for (const s of ChatScopeTypeSchema.options)
      expect(chatScopeTypeFromV3(chatScopeTypeToV3(s))).toBe(s);
    for (const t of TriggerTypeSchema.options)
      expect(triggerTypeFromV3(triggerTypeToV3(t))).toBe(t);
    for (const m of McpTokenKindSchema.options)
      expect(mcpTokenKindFromV3(mcpTokenKindToV3(m))).toBe(m);
  });

  it('значения V3 по spec §8.1', () => {
    expect(triggerTypeToV3('CRON')).toBe('SCHEDULE');
    expect(worktreeKindToV3('ROUTINE')).toBe('WORKFLOW');
    expect(chatScopeTypeToV3('ELEMENT')).toBe('NODE');
    expect(mcpTokenKindToV3('ELEMENT')).toBe('NODE');
    // Новых типов V3 в V2 нет — деградируют в EVENT.
    expect(triggerTypeFromV3('WEBHOOK')).toBe('EVENT');
    expect(triggerTypeFromV3('CHAT_COMMAND')).toBe('EVENT');
  });
});
