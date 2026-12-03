---
name: node-author
description: Создание и правка узлов каталога elsync (TRIGGER, ACTION, DESTINATION): манифест NodeManifest, Zod-схемы, обработчик на INodeExecutionData[], opt-in exposure (MCP/API) и тесты во всех режимах ctx.invocation.
---

# Создание узлов каталога (node-author)

Используется при разработке новых или доработке существующих узлов (`CREATE_NODE`, `EDIT_NODE`, а также при нехватке узла в `CREATE_WORKFLOW`).

## 1. Структура узла в репозитории (`spec §12`)

```text
apps/server/src/nodes/<kind>/<key>/
  manifest.ts      # NodeManifest + Zod configSchema (+ input/output при необходимости)
  handler.ts       # NodeHandler на INodeExecutionData[]
  handler.spec.ts  # юнит-тесты с моками NodeContext во всех режимах invocation
apps/server/src/nodes/index.ts        # регистрация манифеста в каталоге
apps/server/src/nodes/nodes.module.ts # регистрация обработчика в NodeRegistry
```

Где `<kind>` — `triggers` | `actions` | `destinations`, `<key>` — `NodeKeySchema` (например, `telegram.message.trigger`, `image.grayscale.action`, `telegram.message.destination`).

## 2. Манифест (`manifest.ts`) и контракты (`@elsync/shared`)

- Манифест соответствует `NodeManifestSchema` (`apps/server/src/nodes/`), поля `name` и `description` — двуязычные `{ ru, en }`.
- `config` — `z.strictObject(...)`; `configSchema` генерируется с `io: 'input'` (поля с `.default(...)` необязательны для формы UI).
- Контракты батча `INodeExecutionData`, `IBinaryFileRef`, `ExecutionOriginContext`, `ActionInvokeRequest` импортируются только из `@elsync/shared`; интерфейсы обработчиков и `NodeContext` — из `apps/server/src/nodes/`.
- У `TRIGGER`: `inputPorts: []`, `inputKinds: []`, `activationModes`. У `DESTINATION`: `outputPorts: []`, `outputKinds: []`, `preserveIncomingKind`. У `TRIGGER` и `DESTINATION` `exposure` = `{ asApi: false, asMcp: false, visibility: 'private' }`, а `inputSchema`/`outputSchema` запрещены.
- У `ACTION`: `inputPorts` (обычно `[{ name: 'main', kinds }]`), `outputPorts` (для ветвления — несколько портов, например `true`/`false`).

## 3. Обязательное требование для `ACTION`: MCP-ready модуль (`spec §3.2, §10.3`)

Каждый `ACTION` **обязан** проектироваться самодостаточным — один и тот же `handler.ts` **без изменений** должен работать во всех трёх режимах вызова:

| Режим | Точка входа | `ctx.invocation` |
|---|---|---|
| Узел графа | `WorkflowExecutor` (очередь `workflow_runs`) | `'graph'` |
| REST API | `POST /api/v1/actions/:slug/invoke` (`NodeInvoker`) | `'api'` |
| MCP-шлюз | Инструмент `node__<key>` общего шлюза и отдельный stdio-сервер `elsync-mcp --node <key>` | `'mcp'` |

Обязательные правила MCP-ready и безопасности:

1. **Никакой привязки к графу:** `ACTION` **не опирается** на `ctx.node.workflowId` (в режимах `'api'` и `'mcp'` оно `undefined`) и не зависит от `NodeState`; `ctx.ledger` вне графа — no-op.
2. **Явная схема ввода/вывода:** при узком контракте обязательно объявляйте `input` и `output` Zod-схемы (`inputSchema` / `outputSchema`), которые проверяет `NodeInvoker` и публикует `elsync-mcp`.
3. **Opt-in `exposure`:** по умолчанию `exposure = { asApi: false, asMcp: false, visibility: 'private', scopes: [] }`. Активация `asApi`/`asMcp` включает публикацию в API и MCP (`node__<key>`) только при отсутствии жёсткой привязки к графу.
4. **Внешний запуск одного узла:** `elsync-mcp --node <key>` (с `ELSYNC_MCP_TOKEN`) публикует `node__<key>` и проксирует в `POST /api/v1/actions/:slug/invoke` без передачи секретов и без прямых путей `file://`.

## 4. Безопасность и обязательные правила реализации `handler.ts`

- **Строгий TypeScript:** без `any` и без non-null assertion `!`. Ошибки — только типизированный `ElsyncError` (`apps/server/src/common/elsync-error.ts`).
- **Секреты:** значения секретов запрашиваются только в рантайме через `await ctx.secrets.get(ref)` → `SecretValue` (не логировать и не возвращать наружу).
- **Тяжёлые/бинарные данные:** читать и писать только через `ctx.artifacts` (`file://` внутри `ELSYNC_ARTIFACTS_DIR`), в JSON передавать `IBinaryFileRef` и не держать бинарники в JSON/Redis.
- **LLM и prompt-инъекции:** вызовы моделей делать только через `ctx.llm.complete(...)`; любой внешний текст передавать в промпт только через `wrapExternalData()` (`apps/server/src/security/external-data.ts`).
- **Verify-Before-Delete в `DESTINATION`:** перед записью файла/объекта вызывать `await ctx.ledger.expectWrite(...)`, а после доставки возвращать `DeliveryReceipt { ref, sha256, verified: true, provider, deliveredAt }`.
- **Без состояния в RAM:** между запусками данные в памяти процесса не кэшировать.

## 5. Тестирование (`handler.spec.ts`) — обязательно во всех трёх режимах

- В `handler.spec.ts` мокаются `ctx.secrets`, `ctx.artifacts`, `ctx.ledger`, `ctx.llm` (никогда не запрашивать реальные секреты через `request_secret_value_for_test` — этот инструмент всегда запрещён).
- **Для каждого `ACTION` тест `handler.spec.ts` обязан прогонять обработчик во всех трёх режимах `ctx.invocation`: `'graph'`, `'api'` и `'mcp'`** (для `'api'` и `'mcp'` — без `ctx.node.workflowId`, с проверкой `INodeExecutionData[]`).
- После правки проверить `pnpm --filter server build`, `pnpm --filter server typecheck`, `pnpm --filter server test`.
