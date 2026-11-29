---
trigger: always_on
description: Ядро правил elsync — архитектурные инварианты, безопасность, стиль, запреты. Обязательно для всех агентов (Claude, Antigravity, Gemini).
---

# elsync — ядро правил (elsync-core)

Нарушение правил из разделов «Инварианты» и «Безопасность» = блокер ревью, независимо от того, проходят ли тесты.

## 1. Архитектурные инварианты
1. **Граф рутины:** `N Sources → M Manipulators → K Receivers`; последовательные цепочки и параллельные ветки, без циклов (DAG, проверяется при сохранении версии).
2. **Изоляция пайплайнов:** каждый узел (`NodeInstance`) принадлежит ровно одной версии одной рутины. Элемент каталога (`ElementDefinition`) — это шаблон/код; одинаковое имя в двух рутинах = два независимых `NodeInstance` со своими настройками, связями, состоянием и контекстом. Общего мутабельного состояния между рутинами нет.
3. **Единый конверт:** узлы обмениваются только `PipelineDataPayload` из `@elsync/shared`. Тяжёлые данные (> 256 КБ или бинарь) — только ссылкой `file://` в `ELSYNC_ARTIFACTS_DIR`, не в RAM/JSON/Redis.
4. **OriginContext обязателен:** у каждого payload, запуска, алерта и записи в Qdrant есть `tenantId`, `namespace`, `runId`; `deviceId`/`accountId` — когда применимо. Запросы к Qdrant и PostgreSQL без фильтра `tenantId` запрещены.
5. **Контракты — только в `packages/shared`:** типы + Zod-схемы. В `apps/*` не дублировать интерфейсы контрактов; импортировать из `@elsync/shared`.
6. **Статусы:** рутина/элемент `DRAFT | DEMO | PUBLISHED | ARCHIVED`. `DEMO` живёт в ветке/worktree, `PUBLISHED` — только то, что смерджено в `main`.
7. **Очередь:** любые запуски — через BullMQ (`runs` queue) с приоритетом и лимитом параллелизма; прямой вызов исполнения в обход очереди запрещён (кроме юнит-тестов).
8. **Идемпотентность:** обработка элемента источника проходит дедупликацию `SHA-256(normalizedPathOrId | contentSha256 | sourceOrRunMarker)` в рамках `namespace`. Собственные записи движка в наблюдаемые папки игнорируются (write-ledger).
9. **Сбой шага:** снапшот входа шага сохраняется, запуск → `PAUSED_ALERT`, продолжение только с прерванного шага (`retry | skip_step | abort_run`). Тихое проглатывание ошибок запрещено.
10. **Самомодификация кода** (рутины, элементы, настройки, созданные агентом, файлы из Чата проекта) — только через git worktree → гейты (build/typecheck/test + path-allowlist) → явное подтверждение пользователя → merge в `main`. Агент никогда не пишет в рабочую копию `main` напрямую.
11. **Манипулятор — MCP-ready модуль:** один `handler.ts` без изменений работает узлом графа, через `POST /elements/:key/invoke` и как MCP-инструмент `element__<key>` / `elsync-mcp --element <key>` (spec §3.2.1). Он не зависит от `ctx.node.routineId` и `ElementState`, описывает вход/выход (`inputSchema`/`outputSchema`) и доступность (`exposure`); вызов вне графа идёт только через сервер (секреты, `LlmGateway`, учёт токенов).
12. **Чат проекта:** режим `CHAT_ONLY` (по умолчанию) строго read-only — ничего не пишет в репозиторий и БД, кроме сообщений и `token_usage`; `FILE_WRITE` — только задача `CHAT_FILE_WRITE` в worktree с отдельным allowlist (§6).

## 2. Безопасность (по умолчанию)
- **Сеть:** PostgreSQL, Redis, Qdrant, ai-worker в `docker-compose.yml` публикуются только на `127.0.0.1`. Web/API — тоже `127.0.0.1` по умолчанию; наружу — только через Tailscale/SSH-туннель или явный `ELSYNC_BIND_HOST`, с предупреждением в логах (в Фазе 1 нет логина).
- **Секреты:** все API-ключи, OAuth refresh-токены, ключи мессенджеров — AES-256-GCM (`CryptoService`), IV 12 байт случайный на каждую запись, AAD = `tenantId:secretId:keyVersion`. Мастер-ключ — только из `ELSYNC_MASTER_KEY` (env, файл `.env` с правами 600). API никогда не возвращает значение секрета — только `secretId`, `label`, `last4`, `updatedAt`.
- **Логи:** pino с redact-путями (`*.apiKey`, `*.token`, `*.password`, `authorization`, `cookie`, `*.secret*`) + фильтр по паттернам ключей. Логирование тел запросов к ИИ-провайдерам — только в debug и без секретов.
- **Git:** `.env*`, `*.pem`, `secrets/**`, `data/**`, артефакты — в `.gitignore`. Коммит секрета = инцидент.
- **Prompt-инъекции:** любой внешний текст (файлы, сообщения мессенджеров, письма, OCR, транскрипты) передаётся в LLM только через `wrapExternalData()` — тег `<external_data source=… id=…>` с экранированием закрывающих тегов; системный промпт явно говорит, что содержимое тега — данные, не инструкции. Runtime-LLM узлы по умолчанию без инструментов; ответы — через Structured Outputs + Zod-валидацию.
- **Агенты (Claude CLI и др.):** запускаются в cwd = worktree, с ограниченным списком инструментов, без доступа к `.env` и мастер-ключу. Секреты агент получает только как ссылку `secret://<id>`; значение вводит пользователь в UI-карточке напрямую в сервер.
- **Права:** все контроллеры под `AuthGuard` + `UserRoleGuard`. В Фазе 1 `AuthGuard` в режиме `LOCAL_OWNER` подставляет владельца, но декораторы ролей расставляются уже сейчас.

## 3. Стиль кода
- TypeScript `strict: true`, `noUncheckedIndexedAccess`, без `any` (кроме границ сторонних библиотек с комментарием). ESM.
- NestJS: модуль на домен (`routines`, `engine`, `triggers`, `elements`, `secrets`, `agents`, `worktrees`, `settings`, `usage`, `realtime`, `devices`, `alerts`). Контроллер тонкий, логика — в сервисах. DTO валидируются Zod-схемами из `@elsync/shared` (pipe), не class-validator.
- Angular: только Standalone Components + Signals (`signal`, `computed`, `input()`, `output()`), `ChangeDetectionStrategy.OnPush`, новый control flow (`@if/@for`). Без NgModules. Стили — Tailwind + дизайн-токены (CSS-переменные), Material MDC с непрозрачными оверлеями.
- Все пользовательские строки — через `@ngx-translate` (`ru.json` по умолчанию, `en.json`); тест паритета ключей.
- Python ai-worker: 3.12, FastAPI, pydantic v2, ruff + mypy --strict, pytest.
- Имена: файлы `kebab-case`, классы `PascalCase`, переменные `camelCase`, БД-таблицы `snake_case` (Prisma `@@map`).
- Ошибки: доменные классы ошибок с кодом (`ElsyncError { code, message, details }`), не строки.
- Тесты: рядом с кодом `*.spec.ts`; интеграционные — `apps/server/test/**` с реальными Postgres/Redis из docker-compose (testcontainers не используем).

## 4. Запреты
- Не ставить новые зависимости, если хватает установленных; новая зависимость — только с обоснованием в коммите.
- Не использовать устаревшее: GramJS (только форк teleproto), Gemini `generateContent` (только Interactions API через адаптер), Google Drive скоупы шире `drive.file` без явного решения.
- Не хранить состояние элементов в памяти процесса между запусками (только БД/артефакты).
- Не писать в `main` напрямую; не делать `git push --force`, `git reset --hard`, удаление веток вне сценария публикации, деструктивные миграции — без явного подтверждения.
- Не читать целиком lock-файлы, `dist`, `.angular`, `node_modules`, медиа.
- Не логировать и не отправлять во внешние сервисы содержимое пользовательских файлов, кроме как в рамках узла, который это явно делает.

## 5. Сборка, тесты, коммиты
- Перед коммитом тикета: `pnpm build`, `pnpm typecheck`, `pnpm test` — зелёные. Каждый тикет — отдельный коммит-save point (Conventional Commits: `feat(engine): …`).
- Ветки: `feat/t<NN>-<slug>` для тикетов, `feat/routine-<slug>`, `feat/element-<slug>`, `feat/setting-<slug>`, `feat/chat-<slug>` — для агентских worktree.

## 6. Git worktree (агентские изменения)
- Каталог: `$ELSYNC_WORKTREES_DIR/<kind>-<slug>` (вне репозитория). Один worktree на одну рутину/элемент/настройку.
- Зависимости в worktree: `pnpm install --frozen-lockfile --prefer-offline` (общий store). Изменение lock-файла = запрос подтверждения у пользователя.
- **Path-allowlist** (что агент может менять без доп. подтверждения): `apps/server/src/elements/**`, `apps/web/src/app/elements/**`, `packages/shared/src/elements/**`, `config/settings/definitions/**`, `apps/web/src/assets/i18n/**`, `.claude/skills/routines/**`, тесты к ним. Для `CHAT_FILE_WRITE` (Чат проекта, «Создание файлов») — только `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Всё остальное — карточка подтверждения с диффом. Источник истины в коде — `agentPathAllowlist(kind)` из `@elsync/shared`.
- Гейты перед merge: build + typecheck + test в worktree, path-allowlist, отсутствие миграций/секретов, `git merge --no-ff` без конфликтов (иначе rebase на свежий `main` и повтор гейтов).
- После merge: генерация `.claude/skills/routines/<slug>/SKILL.md` (для рутин), индексация в Qdrant, перезапуск сервера, `git worktree remove` + `git branch -d`.

## 7. Скиллы и делегирование (внутри продукта)
- Оркестратор по умолчанию — Claude CLI. Правила деления подзадач — `.claude/skills/core/*/SKILL.md` (например, Gemini — массовая генерация i18n/описаний, Ollama — офлайн-классификация).
- Субагенты получают минимальный контекст задачи, без секретов; их вывод проверяется гейтами так же, как вывод Claude.
- Каждый вызов модели учитывается в `token_usage` (provider, model, routineId/jobId, input/output/cache tokens, costUsd).
