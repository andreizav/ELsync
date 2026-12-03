# elsync — ядро правил (elsync-core, V3)

Нарушение правил из разделов «Инварианты» и «Безопасность» = блокер ревью, независимо от того, проходят ли тесты.
Нормативная спецификация — `docs/spec.md` (V3); план и порядок тикетов — `docs/v3-refactor-plan.md`; архив V2 — `docs/archive/`.

Подробности — читать по задаче:
- `.agents/rules/elsync-architecture.md` — инварианты §0–§1 целиком: карта V2 → V3, контракт данных, Queue Mode, идемпотентность, Alert & Resume, Action/Tool, пульт DB-First, 3-Tier RAG.
- `.agents/rules/elsync-agents.md` — git worktree, path-allowlist, гейты merge, скиллы и 3-уровневое делегирование (§6–§7).

## 0. Словарь
Новый код — только словарь V3: `Workflow`, `Node` (`TRIGGER | ACTION | DESTINATION`), `INodeExecutionData[]`, `DeliveryReceipt`, tenant `owner`. Старый модуль без своего тикета-переименования правится в стиле окружающего кода; переходные алиасы (`@deprecated`, `/routines/*`, `/elements/*`) живут до V3-28 и в новом коде не используются.

## 1. Инварианты (кратко; полный текст — `elsync-architecture.md`)
1. Сценарий — DAG `Triggers → Actions → Destinations` (порты, слияния, без циклов); триггер — узел графа.
2. Узлы обмениваются только батчами `INodeExecutionData[]` из `@elsync/shared` (`json` ≤ 256 КБ); тяжёлое — только ссылкой `file://` внутри `ELSYNC_ARTIFACTS_DIR`.
3. `tenant_id` (`owner`) + `namespace` во всех таблицах и коллекциях; запрос к PostgreSQL/Qdrant без `tenantId` запрещён типами и рантаймом.
4. Контракты — только в `packages/shared` (типы + Zod); в `apps/*` не дублировать.
5. Любой запуск — через BullMQ с детерминированным `jobId`; в обход очереди — только в юнит-тестах. Состояние узлов — только БД/артефакты.
6. Action = Tool: одна реализация для graph/api/mcp, `exposure` opt-in; пользовательский код — только QuickJS/WASM (≤ 128 МБ, ≤ 30 с).
7. Пульт и чат — Read-Only по умолчанию; изменения кода — `agent_instructions` → git worktree. Исключение (решение владельца): команда чата `/work` переводит тред с CLI-целью в режим полного контроля над `ELSYNC_REPO_DIR` (как агент в IDE; запрещены `git push`, `git reset --hard`, `rm -rf`, `.env`/секреты), `/read` — обратно. Ровно 2 записи на сообщение (`INSERT QUEUED` + один `UPDATE`); стрим — только Socket.IO в RAM.
8. В Qdrant — только сжатые сводки/факты/досье с `raw_entry_ids[]`; сырые реплики — никогда.
9. Ошибки не проглатываются: `PAUSED_ALERT` с продолжением с прерванного шага; `MOVE_TO_CLOUD` — только Verify-Before-Delete.
10. UI-First: каждый тикет — видимый результат и скриншоты `pnpm ui:snap` в `reports/ui/<ticket>/`.

## 2. Безопасность (по умолчанию)
- **Сеть:** PostgreSQL, Redis, Qdrant, `ai-worker`, `worker` — строго `127.0.0.1`/внутренняя сеть docker. Web/API — `127.0.0.1` по умолчанию; наружу только Tailscale/SSH или явный `ELSYNC_BIND_HOST` с WARN в логах. Вебхуки: токен/HMAC на каждый триггер, лимит тела, rate limit.
- **Секреты:** AES-256-GCM (`CryptoService`), IV 12 байт случайный на запись, AAD = `tenantId:secretId:keyVersion` (смена `tenantId` = перешифровка через `CryptoService`, не SQL). Мастер-ключ — только `ELSYNC_MASTER_KEY` (`.env`, права 600). API не возвращает значения секретов — только `secretId`, `label`, `last4`, `updatedAt`.
- **Токены MCP/API:** только SHA-256 хэш (`mcp_access_tokens`), привязка к `tenantId`, `namespace`, `scopes`, разрешённым узлам.
- **Логи:** pino redact (`*.apiKey`, `*.token`, `*.password`, `authorization`, `cookie`, `*.secret*`) + `SecretScrubber`. Тела LLM-запросов — только debug и без секретов.
- **Prompt-инъекции:** любой внешний текст (файлы, мессенджеры, вебхуки, письма, OCR, STT) — только через `wrapExternalData()`; runtime-LLM узлы без инструментов, ответы — Structured Outputs + Zod.
- **Агенты (Claude CLI и др.):** `cwd = worktree`, allowlist инструментов и env (`ELSYNC_MASTER_KEY`, `DATABASE_URL` вырезаны; на macOS сохраняются `USER`/`LOGNAME`/`TMPDIR`/`LANG`). Секреты — только `secret://<id>`.
- **Права:** все контроллеры под `AuthGuard` + `UserRoleGuard` (`OWNER | ADMIN | CONSOLE_RESTRICTED | CHILD_SOURCE_ONLY`), `@RequireAction(...)` на каждом роуте (Фазы 1–3 — `LOCAL_OWNER`).

## 3. Стиль кода
- TypeScript `strict`, `noUncheckedIndexedAccess`, без `any` (кроме границ сторонних библиотек с комментарием) и без `!`. ESM.
- NestJS: модуль на домен (`workflows`, `engine`, `triggers`, `nodes`, `sandbox`, `ingestion`, `memory`, `chat`, `agents`, `worktrees`, `preview`, `mcp`, `secrets`, `settings`, `usage`, `realtime`, `devices`, `alerts`). Контроллер тонкий, логика — в сервисах. DTO — Zod из `@elsync/shared` (`ZodValidationPipe`), не `class-validator`.
- Узлы: `apps/server/src/nodes/{triggers,actions,destinations}/<key>/{manifest,handler,handler.spec}.ts`.
- Angular 22: Standalone + Signals (`signal`, `computed`, `linkedSignal`, `input()`, `output()`), `OnPush`, `@if/@for/@switch`, без NgModules. Tailwind + дизайн-токены, Material MDC с непрозрачными оверлеями (`var(--el-bg-overlay)`). Главный экран — Chat-First пульт; холст — вторичный.
- Все пользовательские строки — `@ngx-translate` (`ru.json` по умолчанию, `en.json`); тест паритета ключей и тест-сторож старых терминов обязательны.
- Python `ai-worker`: 3.12, FastAPI, pydantic v2, `ruff` + `mypy --strict`, `pytest`.
- Имена: файлы `kebab-case`, классы `PascalCase`, переменные `camelCase`, таблицы `snake_case` (`@@map`).
- Ошибки: `ElsyncError { code, message, details }`, не голые строки и не тихие `catch`.
- Тесты: юнит — `*.spec.ts` рядом с кодом; интеграционные — `apps/server/test/**` на реальных Postgres/Redis/Qdrant (без testcontainers); e2e — `apps/web/e2e*`.

## 4. Запреты
- Не использовать **Supabase** и **Railway**.
- Не поднимать отдельный процесс или контейнер на узел; динамический код — только QuickJS/WASM.
- Не использовать устаревшее: `GramJS` (только `teleproto`), Gemini `generateContent` (только Interactions API), Google Drive скоупы шире `drive.file` без подтверждения `OWNER`.
- Не вводить в новый код термины `Routine`, `Element`, `Source`, `Manipulator`, `Transformer`, `Receiver`, `PipelineDataPayload` (кроме адаптеров импорта V1 и миграций).
- Не ставить новые зависимости, если хватает установленных; новая — с обоснованием в коммите.
- Не хранить состояние узлов в памяти процесса между запусками (только БД/артефакты).
- Не писать в `main` напрямую; без явного подтверждения — никаких `git push --force`, `git reset --hard`, удаления веток вне сценария публикации, деструктивных миграций.
- Не читать целиком lock-файлы, `dist`, `.angular`, `node_modules`, медиа.
- Не логировать и не отправлять во внешние сервисы содержимое пользовательских файлов/сообщений, кроме узла, который это явно делает.

## 5. Сборка, тесты, коммиты
- Перед коммитом тикета: `pnpm format && pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm format:check` (+ `pnpm test:int` и `pnpm test:e2e`/`test:e2e:full` при изменении БД/API/UI) — зелёные; `pnpm ui:snap` для UI-First отчёта.
- Коммит-save point на тикет: `feat(scope): V3-NN — …`; отметка `[x]` в `docs/v3-refactor-plan.md`.
- Авто-мерж: после зелёных гейтов тикета или отдельной задачи ветка сразу локально вливается в `main` (`git checkout main && git merge --no-ff <branch> -m "merge: …"`) **без запроса подтверждения** (`git push`, `--force`, удаление веток — по-прежнему только с подтверждения).
- Ветки: `feat/v3-<phase>-<slug>` для тикетов V3; агентские worktree — `feat/workflow-<slug>`, `feat/node-<key>`, `feat/setting-<key>`, `feat/chat-<slug>`.
