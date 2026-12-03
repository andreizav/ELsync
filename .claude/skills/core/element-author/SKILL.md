---
name: element-author
description: Создание и правка элементов каталога elsync (SOURCE, MANIPULATOR, RECEIVER): манифест, Zod-схемы, обработчик, обязательный MCP-ready контракт манипулятора (§3.2.1) и тесты во всех режимах ctx.invocation.
---

# Создание элементов каталога (element-author)

> **Переход на V3 (2026-12-03).** Целевой словарь и контракты — `docs/spec.md` (V3: Workflow / Node / Trigger / Action / Destination, `INodeExecutionData`). До тикета V3-08 (`docs/v3-refactor-plan.md`) код и этот скилл используют имена V2; ссылки вида `§N` ведут в `docs/archive/spec-v2.md`. В V3-08 скилл переименовывается в `node-author`.

Используется при разработке новых или доработке существующих элементов (`CREATE_ELEMENT`, `EDIT_NODE`, а также при нехватке элемента в `CREATE_ROUTINE`).

## 1. Структура элемента в репозитории (§10.7)

```text
apps/server/src/elements/<kind>/<key>/
  manifest.ts      # defineElement(...) + Zod configSchema (+ input/output при необходимости)
  handler.ts       # SourceHandler | ManipulatorHandler | ReceiverHandler
  handler.spec.ts  # юнит-тесты с моками ElementContext
apps/server/src/elements/index.ts            # регистрация манифеста в BUILTIN_ELEMENTS
apps/server/src/elements/elements.module.ts  # регистрация обработчика в ElementsModule.onModuleInit
```

Где `<kind>` — `source` | `manipulator` | `receiver`, `<key>` — `ElementKeySchema` (например, `telegram.message.source` или `image.grayscale`).

## 2. Манифест (`manifest.ts`) и контракты (`@elsync/shared`)

- Манифест создаётся через `defineElement(...)` (`apps/server/src/elements/define-element.ts`), поля `name` и `description` — двуязычные `{ ru, en }`.
- `config` — `z.strictObject(...)`; `configSchema` генерируется автоматически с `io: 'input'` (поля с `.default(...)` необязательны для формы UI).
- Контракты конверта `PipelineDataPayload`, `NodeInput`, `FileRef`, `OriginContext`, `ElementInvokeInput` импортируются только из `@elsync/shared`; интерфейсы обработчиков и `ElementContext` — из `apps/server/src/elements/element-handler.ts`.
- У `SOURCE`: `inputKinds: []`, `supportsWatch` при наличии `watch()`. У `RECEIVER`: `outputKinds: []`, `preserveIncomingKindDefault`. У `SOURCE` и `RECEIVER` `exposure` = `{ api: false, mcp: false }`, а `inputSchema`/`outputSchema` запрещены.

## 3. Обязательное требование для `MANIPULATOR`: MCP-ready модуль (§3.2.1)

Каждый `MANIPULATOR` **обязан** проектироваться самодостаточным — один и тот же `handler.ts` **без изменений** должен работать во всех трёх режимах вызова:

| Режим | Точка входа | `ctx.invocation` |
|---|---|---|
| Узел графа | `RunExecutor` (очередь `runs`) | `'graph'` |
| REST API | `POST /api/v1/elements/:key/invoke` (`ElementInvoker`) | `'api'` |
| MCP-шлюз | Инструмент `element__<key>` общего шлюза и отдельный stdio-сервер `elsync-mcp --element <key>` | `'mcp'` |

Обязательные правила MCP-ready:

1. **Никакой привязки к графу:** манипулятор **не опирается** на `ctx.node.routineId` (в режимах `'api'` и `'mcp'` оно `undefined`) и не зависит от `ElementState`; `ctx.ledger` вне графа — no-op.
2. **Явная схема ввода/вывода:** если вход или выход манипулятора уже общего конверта (`ElementInvokeInput` / `PipelineDataPayload`), обязательно объявляйте `input` и `output` Zod-схемы в `defineElement(...)` (из них генерируются `inputSchema` и `outputSchema` манифеста, которые проверяет `ElementInvoker` и публикует `elsync-mcp`).
3. **Явный `exposure`:** указывайте `exposure: { api: true, mcp: true }` (по умолчанию для `MANIPULATOR` — `{ api: true, mcp: true }`). Если манипулятору принципиально нужны `routineId` или `ElementState`, автор **явно** задаёт `exposure: { api: false, mcp: false }`.
4. **Внешний запуск одного манипулятора:** через `elsync-mcp --element <key>` (с `ELSYNC_MCP_TOKEN` из `/mcp-tokens`) публикуется ровно один инструмент `element__<key>` (точки в ключе заменяются на `_`), который проксирует вызов в `POST /api/v1/elements/:key/invoke` сервера без передачи секретов процессу MCP.

## 4. Безопасность и обязательные правила реализации `handler.ts`

- **Строгий TypeScript:** без `any` и без non-null assertion `!`. Ошибки — только типизированный `ElsyncError` (`apps/server/src/common/elsync-error.ts`).
- **Секреты:** значения секретов запрашиваются только в рантайме через `await ctx.secrets.get(ref)` → `SecretValue` (не логировать и не возвращать наружу).
- **Тяжёлые/бинарные данные:** читать и писать только через `ctx.artifacts.read(ref)` и `ctx.artifacts.write(name, data, mime)` (`file://` внутри `ELSYNC_ARTIFACTS_DIR`), не держать в JSON/Redis.
- **LLM и prompt-инъекции:** вызовы моделей делать только через `ctx.llm.complete({ purpose: 'element_runtime', ... })`; любой внешний текст передавать в промпт только через `wrapExternalData()` (`apps/server/src/security/external-data.ts`).
- **Анти-петля в `RECEIVER`:** перед записью файла/объекта вызывать `await ctx.ledger.expectWrite(absPathOrRemoteId, sha256)`.
- **Без состояния в RAM:** между запусками данные в памяти процесса не кэшировать.

## 5. Тестирование (`handler.spec.ts`) — обязательно во всех трёх режимах

- В `handler.spec.ts` мокаются `ctx.secrets`, `ctx.artifacts`, `ctx.ledger`, `ctx.llm` (никогда не запрашивать реальные секреты через `request_secret_value_for_test` — этот инструмент всегда запрещён).
- **Для каждого `MANIPULATOR` тест `handler.spec.ts` обязан прогонять `handler.process(input, ctx)` во всех трёх режимах `ctx.invocation`: `'graph'`, `'api'` и `'mcp'`** (для `'api'` и `'mcp'` — без `ctx.node.routineId`, с проверкой валидности выходного `PipelineDataPayload` и ожидаемых полей).
- После правки проверить `pnpm --filter server build`, `pnpm --filter server typecheck`, `pnpm --filter server test`.
