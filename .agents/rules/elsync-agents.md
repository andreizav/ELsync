---
trigger: model_decision
description: Elsync agent changes and delegation — git worktree layout, path-allowlist, merge gates, post-merge steps, skills and 3-tier subagent delegation. Read when working on worktrees, agent_instructions, CLI orchestrators, skills or subagents.
---

# elsync — агентские изменения и делегирование (V3)

Читать при работе с git worktree, `agent_instructions`, CLI-оркестраторами, скиллами и субагентами. Ядро правил — `elsync-core.md`.

## 6. Git worktree (агентские изменения)
- Каталог: `$ELSYNC_WORKTREES_DIR/<kind>-<slug>` (вне репозитория). Один worktree на сценарий/узел/настройку/чат-задачу.
- Зависимости: `pnpm install --frozen-lockfile --prefer-offline`. Изменение lock-файла = запрос подтверждения.
- **Path-allowlist** (источник истины — `agentPathAllowlist(kind)` в `@elsync/shared`): `apps/server/src/nodes/**`, `apps/web/src/app/nodes/**`, `packages/shared/src/nodes/**`, `config/settings/definitions/**`, `apps/web/src/assets/i18n/**`, `.claude/skills/workflows/**` и тесты к ним; `CHAT_FILE_WRITE` — `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Остальное — карточка `CONFIRM` с диффом. (До V3-08 действуют пути V2: `elements/**`, `.claude/skills/routines/**`.)
- Гейты перед merge: build + typecheck + test в worktree, allowlist, без миграций/секретов, `git merge --no-ff` без конфликтов (иначе rebase на свежий `main` и повтор). Поломка `main` после merge → авто-`git revert` + Alert.
- После merge: `.claude/skills/workflows/<slug>/SKILL.md`, выборочная индексация в Qdrant, перезапуск (`scripts/deploy.sh` / код 75, включая `worker`), `git worktree remove` + `git branch -d`.

## 7. Скиллы и 3-уровневое делегирование
- Скиллы оркестрации — `.claude/skills/core/{workflow-builder,node-author,settings-extender,delegation}/SKILL.md` (до V3-08 — `routine-builder`, `element-author`).
- **Tier 1 — локальные (Ollama / LM Studio, $0):** поиск/суммаризация, `rollingSummary`, RAG-компакция, форматирование JSON/MD, эмбеддинги, типовые алерты.
- **Tier 2 — быстрые облачные (Gemini Flash, Claude Haiku):** срезы кода, юнит-тесты, Zod/OpenAPI, черновики `README`/`SKILL.md`/i18n, изолированные модули.
- **Tier 3 — оркестратор (Claude CLI / флагманы):** архитектура, кросс-файловый рефакторинг, миграции, песочница, крипто, приёмка вывода субагентов, финальные гейты.
- Fallback/эскалация: недоступность или провал валидации/тестов → следующий уровень. Каждый вызов — `token_usage` (`provider`, `model`, `tier`, `workflowId`/`jobId`/`agentInstructionId`, токены, `costUsd`) и проверка `token_budgets`.
