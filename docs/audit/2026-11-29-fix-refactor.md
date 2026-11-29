# Аудит elsync: Fix & Refactoring (2026-11-29)

База: `main` @ `b8ae808`. Baseline: `pnpm typecheck` ✅, `pnpm lint` ✅, `pnpm test` ✅ (shared 187, server 199, web 20, ai-worker 7, root 14).
Охват: движок (`engine/*`), очередь, recovery, триггеры, dedup/write-ledger, элементы, артефакты, worktree/публикация, MCP-инструменты, realtime, web (выборочно).
Не охвачено глубоко: `preview/*`, `google-oauth`, `llm-gateway`, `chat.service`, `ai-worker` — кандидаты на второй проход.

Уровни: **P0** — потеря/порча данных или падение процесса; **P1** — неверное поведение в реальном сценарии; **P2** — гонки/деградация/долг.

---

## A. Fix — баги

### P0

**A1. Dedup-записи «зависают» в `IN_PROGRESS` → файлы навсегда пропускаются.**
`run-executor.service.ts:349` — `tryAcquire` ставит `IN_PROGRESS` на каждый item при перечислении. Освобождение (`markDone`/`markFailed`) есть только при завершении item (`:680–686`) и при падении шага (`:877–880`).
Не освобождаются: (1) отмена запуска / `abort_run` (`finalizePass`, `:935–946`) — все необработанные items; (2) падение run целиком (`catch`, `:238–253`); (3) сбой транзакции создания item (`:366`).
Следующий запуск без `reprocess`: `tryAcquire` видит чужой `IN_PROGRESS` → `false` → item тихо пропущен. Нарушает инварианты 8 и 9 (тихое проглатывание).
Fix: при `ABORTED`/`FAILED` — `dedupEntry.updateMany({ where: { tenantId, runId, status: 'IN_PROGRESS' }, data: { status: 'FAILED' } })`; в `tryAcquire` считать `IN_PROGRESS` чужого *терминального* run свободным.

**A2. Fan-in (N источников → 1 узел) молча ломается.**
Валидатор (`graph-validator.service.ts`) допускает несколько входящих рёбер, а движок хранит одного родителя: `incomingByKey.set(e.toNodeKey, e.fromNodeKey)` (`run-executor.service.ts:169–172`) — последнее ребро перетирает остальные. Для item из «не последнего» источника у узла нет `inputSnapshotId` и нет выхода родителя → шаг `SKIPPED` (`:535–541`) → run `PARTIAL`, dedup `FAILED`. Прямо противоречит инварианту 1 (`N Sources → …`).
Fix: `incomingByKey: Map<string, string[]>`; вход узла — выход того родителя, который есть у данного item (item принадлежит ровно одному источнику). Либо (быстро) запретить fan-in в валидаторе до решения о merge-семантике. Нужен тест «2 источника → 1 манипулятор».

**A3. Необработанные rejection роняют сервер.**
Node 24 по умолчанию завершает процесс при unhandled rejection; обработчика `process.on('unhandledRejection')` нет. Fire-and-forget без `.catch`:
- `triggers.service.ts:307` (`void this.onWatchPayload`), `:351` (`void this.flushWatchBatch`), `:430` (`void this.pollDriveChangesOnce` — любой сетевой сбой Drive API раз в 60 с);
- `elements/source/local.folder.source/handler.ts:210,213` (`void handleEvent` — сбой Redis/ledger/записи артефакта).
Fix: обёртка `fireAndLog(promise, logger, ctx)` в `common/`; в catch — лог + алерт для поллинга Drive.

### P1

**A4. Публикация переключает ветку живой рабочей копии.**
`worktree.service.ts:703` — `git checkout main` в `ELSYNC_REPO_DIR` (в dev = репозиторий разработчика). Текущая ветка разработчика молча меняется на `main` и не возвращается; при грязном дереве merge может пройти поверх незакоммиченных правок.
Fix: перед merge проверять `rev-parse --abbrev-ref HEAD == main` и пустой `status --porcelain`, иначе `PUBLISH_REPO_DIRTY` (409); правильнее — отдельный integration-worktree для `main`.

**A5. Rebase при конфликте: нет `rebase --abort` и устаревший `baseCommit`.**
`worktree.service.ts:708–718`: (а) упавший `git rebase main` оставляет worktree в состоянии rebase — следующий `commitDirtyWorktreeChanges` закоммитит маркеры конфликта; (б) после успешного rebase повторные гейты считают дифф `wt.baseCommit..HEAD` (`:1234`, two-dot) от **старой** базы → в дифф попадают чужие коммиты `main` → ложные `FORBIDDEN`/allowlist-нарушения, публикация падает с общим «Гейты после rebase не пройдены».
Fix: `rebase --abort` в catch; после rebase — `baseCommit = merge-base main HEAD`, сохранить в `worktree`.

**A6. Redis-лок `lock:git` истекает посреди публикации.**
`worktree.service.ts:1419` — TTL 30 с без продления, а публикация = гейты (до 300 с на стадию) + rebase + повторные гейты + post-merge build. Через 30 с другой процесс (превью-инстанс, второй сервер) берёт лок → параллельные git-операции над `main`.
Fix: watchdog-продление (`PEXPIRE` каждые 10 с по токену) или TTL ≥ суммарного таймаута.

**A7. Сбой после merge оставляет задачу в `PUBLISHING`.**
`worktree.service.ts:741–934`: исключение в `generateAndCommitRoutineSkill`, `syncSettingsDefinitionsFromRepo`, `publishVersion`, `indexExperienceOnPublish` или в самом `git revert` (`:776`) — merge в `main` уже есть, а `agentJob.status` остаётся `PUBLISHING`, worktree не убран, UI висит.
Fix: try/catch вокруг шагов 4–6 → `FAILED` + `PUBLISH_POST_MERGE_FAILED` с `mergeCommit` в details; индексацию в Qdrant сделать best-effort.

**A8. Ошибка в одном item не останавливает остальные воркеры.**
`run-executor.service.ts:1190–1203` + `:238`: исключение из `executeItem` (например, Prisma) реджектит `Promise.all`, run помечается `FAILED`, но остальные воркеры `runWithConcurrency` продолжают выполнять items — включая приёмники с внешними побочными эффектами — после финализации.
Fix: в `catch` вызывать `ac.abort()` до записи статуса; `runWithConcurrency` — останавливать раздачу при первой ошибке.

**A9. Прерванный шаг остаётся `RUNNING`.**
`run-executor.service.ts:721` — при `signal.aborted` выход без записи статуса шага; item тоже остаётся `RUNNING`. В журнале шагов (`run-step-log`) у `ABORTED` запуска висят «бегущие» шаги.
Fix: при отмене — шаг и item → `SKIPPED` (или отдельный `ABORTED`), `finishedAt`.

**A10. Потеря путей FILE_WATCH-батча (гонка).**
`trigger-batch.service.ts:29–36` — `SMEMBERS` + `DEL` не атомарны; `triggers.service.ts:372–386` — пути дописываются в найденный `QUEUED` run, который в этот момент может уже перечислять источник. Пути, добавленные между чтением и удалением/после `consumePaths`, теряются.
Fix: атомарный consume (`MULTI`/Lua или `SPOP count`); добавлять в существующий run только если `enumeratedAt IS NULL`, иначе новый run.

**A11. DRIVE_CHANGES: курсор сдвигается до создания run.**
`triggers.service.ts:468–499` — `nextPageToken` сохраняется раньше `createAndDispatchRun`; если создание/диспетчер упал (например, `QUEUE_UNAVAILABLE`), изменения потеряны. Плюс `setInterval` без защиты от наложения: медленный опрос + следующий тик = два run на одни изменения.
Fix: сохранять курсор после успешного создания run (в одной транзакции с `run.create`); флаг `inFlight` на триггер.

**A12. Recovery не чистит Redis-множество `dispatched`.**
`run-recovery.service.ts:45–74` переводит `RUNNING → QUEUED`, но id остаётся в `${prefix}:dispatched:${routineId}` (TTL 1 ч, `runs-queue.service.ts:279`). `dispatchRoutineSerialized` исключает такие id из кандидатов (`:262`) и считает их занятым слотом → после краша запуск может стоять до часа.
Fix: в recovery — `SREM` orphaned id из `dispatched` перед `dispatchRoutine`.

### P2

- **A13.** `dispatchRoutineSerialized` при неудаче лока (3 с) просто `return` (`runs-queue.service.ts:229–233`) — `QUEUED` запуск ждёт следующего события; нужен периодический sweeper `QUEUED` или повтор.
- **A14.** `countHint` для батч-запуска FILE_WATCH считает всю папку (`local.folder.source/handler.ts:139–143`), прогресс показывает «0 / 1000» для батча из 1 файла.
- **A15.** Конфиги элементов не валидируются: `ctx.node.config as XxxConfig` во всех 7 обработчиках (`llm.transform` без `instructions` отправит в LLM строку `"undefined"`). Парсить Zod-схемой манифеста в `buildContext`/обработчике.
- **A16.** `saveDraftGraph`: `version = latest + 1` внутри транзакции без блокировки (`routines.service.ts:308–322`) — параллельное сохранение (агент через MCP + UI) → P2002 → 500.
- **A17.** Алерт отката публикации привязывается к «последнему шагу любого run рутины» (`worktree.service.ts:783–826`); если рутина ни разу не запускалась — алерта нет вообще. Сделать `runId/stepId` у `Alert` nullable.
- **A18.** Запросы без `tenantId` (инвариант 4): `update/findUnique({ where: { id } })` — 12 мест (`run-executor` ×4, `worktree.service` ×3, `triggers.service.ts:361,441`, `settings`, `google-oauth`, `chat`, `alerts`); `run-recovery` сканирует все тенанты. Для системных путей — явный комментарий-исключение, остальное перевести на `updateMany`/составной where.

---

## B. Refactoring

### Производительность / ресурсы
- **B1. Источник копирует всю папку в артефакты на каждом запуске.** `local.folder.source/handler.ts:107–113` — `readFile` + `artifacts.write` для каждого файла *до* дедупликации (она в движке). 1000 уже обработанных файлов = 1000 копий и полное чтение в RAM на каждый cron/manual. Решение: источник считает `dedupKey` и вызывает `dedup.isAlreadyProcessed` до копирования; sha256 — потоково.
- **B2. Нет очистки артефактов.** В `ArtifactsService` нет retention/GC — `ELSYNC_ARTIFACTS_DIR` растёт бесконечно (вместе с B1 — быстро). Нужен ретеншн по завершённым run (настройка `artifacts.retentionDays`).
- **B3. Файлы целиком в памяти.** `readStreamToBuffer` в `local.folder.receiver`, `gdrive.folder.receiver`, `image.grayscale`; `readFile` в источнике — противоречит инварианту 3 для больших бинарей. Перейти на стримы (`pipeline` + hash-transform).
- **B4. `computeAndSyncProgress` — O(items+steps) на каждый вызов** (`run-executor.service.ts:983–1025`): грузит все items и steps run и пишет `run` каждые 250 мс. Заменить на `groupBy`/`count` по статусам.
- **B5. Гейты build/typecheck/test параллельно в одном worktree** (`worktree.service.ts:501–523`): `typecheck` и `build` оба генерируют Prisma-клиент в `src/generated` → гонка записи файлов, флейки. Запускать последовательно или `build` → (`typecheck` ∥ `test`).
- **B6.** `parseRetryDelaysMs()` и `ENGINE_MAX_ATTEMPTS` парсятся на каждый шаг (`:715–716`) — вынести в конструктор, как `itemConcurrency`.

### Структура / дублирование
- **B7. Два glob-матчера:** `matchGlobPath` (`worktree.service.ts:78`, регистрозависимый) и `matchGlob` (`local.folder.source/handler.ts:~55`, `'i'`) — одна реализация в `common/glob.ts` с флагом.
- **B8. God-классы:** `worktree.service.ts` (1478 строк: git, гейты, дифф, публикация, skill, Qdrant, settings) → `GitService`, `GateRunner`, `DiffService`, `PublishPipeline` (шаги как отдельные функции — заодно решает A7). `run-executor.service.ts` (1222) → `SourceEnumerator`, `StepRunner`, `RunFinalizer`. `mcp-tools.service.ts` (1005) → по файлу на инструмент.
- **B9. Повторяющиеся структурные типы узла** в `run-executor` (`enumerateSources`, `executeItem`, `executeStepWithRetries`, `buildContext` — 4 копии) → один `type ExecNode = Prisma.NodeInstanceGetPayload<{ include: { elementDefinition: true } }>`.
- **B10. Три топосортировки:** `run-executor.service.ts:1156`, `worktree.service.ts:91`, `graph-validator.service.ts` — в `packages/shared` (`topoSort(graph)`), с тестами.
- **B11.** Дублированная проверка `!build.ok || !typecheck.ok || !test.ok || !allowlist.ok` (`worktree.service.ts:668, 710`) → `gatesPassed(result)` в `@elsync/shared`.
- **B12.** Fire-and-forget + `.catch(() => {})` — 30 мест (`preview-instance.manager` ×12, `runs-queue` ×6, `worktree` ×5, `triggers` ×4): часть — легитимный cleanup, часть прячет ошибки (`releaseLock`, `git merge --abort`). Единый хелпер `bestEffort(promise, logger, label)` с debug-логом.
- **B13.** Web: `activeRunId` в `routine-workspace.component.ts` — обычное поле в OnPush/Signals-компоненте; эвристика `matchesNode` по `perNode[nodeKey]` может подхватить чужой run с теми же ключами узлов. Перевести на `signal` и фильтровать строго по `routineId`.

### Тесты (пробелы)
- Fan-in (A2), отмена run с проверкой dedup (A1), падение воркера посреди run (A8), rebase-путь публикации (A5), атомарность батча (A10). Web — 20 тестов на ~80 файлов: нет тестов `routine-workspace`, `chat-panel`, `run-step-log`.

---

## Рекомендуемый порядок (тикеты)
1. `fix/engine-dedup-release` — A1 + A8 + A9 (одна зона, общий тест отмены).
2. `fix/engine-fan-in` — A2 (+ B10 топосорт в shared).
3. `fix/unhandled-rejections` — A3 + B12.
4. `fix/publish-safety` — A4 + A5 + A6 + A7 (+ B5).
5. `fix/triggers-races` — A10 + A11 + A12 + A13.
6. `refactor/source-artifacts` — B1 + B2 + B3.
7. Остальное P2/рефакторинг — по мере касания кода.
