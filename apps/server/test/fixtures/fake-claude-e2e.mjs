#!/usr/bin/env node
// Обёртка фейкового Claude CLI для Playwright e2e T10: сценарий выбирается по тексту промпта
// (env дочернего процесса очищен до allowlist, поэтому сценарий задаётся здесь, а не снаружи).
process.env['FAKE_CLAUDE_SCENARIO'] ??= 'e2e_auto';
await import('./fake-claude.mjs');
