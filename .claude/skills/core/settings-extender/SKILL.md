---
name: settings-extender
description: Добавление декларативных настроек и секретов (SettingDefinition), показ инструкций пользователю и безопасный запрос секретов через ask_user (SECRET -> secret://<id>).
---

# Расширение настроек и запрос секретов (settings-extender)

> **Переход на V3 (2026-12-03).** Целевой словарь и контракты — `docs/spec.md` (V3: Workflow / Node / Trigger / Action / Destination, `INodeExecutionData`). До тикета V3-08 (`docs/v3-refactor-plan.md`) код и этот скилл используют имена V2; ссылки вида `§N` ведут в `docs/archive/spec-v2.md`. В V3-08 скилл обновляется под словарь V3 (имя прежнее).

Используется при задачах `ADD_SETTING` или когда при сборке рутины/элемента нужны новые параметры конфигурации, API-ключи, токены ботов или выбор папки.

## 1. Контракт `SettingDefinition` (`@elsync/shared`)

Файл определения сохраняется в worktree по пути `config/settings/definitions/<key>.json` (имя файла строго совпадает с `key`):

- `key`: шаблон `^[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+)*$` (например, `telegram.botToken`, `openai.apiKey`).
- `group`: имя группы в UI (например, `telegram`, `integrations`).
- `label`: `{ ru: string, en: string }` (обязательно оба языка).
- `help`: `{ ru: string, en: string }` (опциональная подсказка).
- `type`: `'string' | 'secret' | 'number' | 'boolean' | 'select' | 'json'`.
- `options`: непустой массив уникальных строк (только при `type: 'select'`, иначе запрещён).
- `required`: `boolean`.
- `origin`: `'GENERATED'` для настроек, создаваемых агентом.

## 2. Порядок работы через MCP-инструменты

1. Проверить текущие настройки через `get_job_context` (`settingDefinitions`, `settingValues` — значения секретов приходят замаскированными как `null` с флагом `isSet` и `last4`), чтобы не дублировать существующие ключи.
2. Если для получения токена/ключа пользователю нужно выполнить шаги во внешнем сервисе (например, `@BotFather` в Telegram, консоль провайдера), сначала отправить карточку инструкций:
   - `ask_user({ kind: 'INSTRUCTIONS', title: '...', body: '<пошаговый markdown>' })`.
3. Объявить новую настройку через MCP **`define_setting`**:
   - инструмент валидирует `SettingDefinition` и записывает `config/settings/definitions/<key>.json` в worktree (путь входит в allowlist). При публикации (`publish`) сервер автоматически перенесёт определение в БД (`setting_definitions`).
4. Если настройка имеет `type: 'secret'` и значение ещё не задано, запросить ввод секрета у пользователя через MCP **`ask_user`**:
   - `ask_user({ kind: 'SECRET', title: '...', body: '...', settingKey: '<key>' })`.
   - Пользователь вводит значение напрямую в защищённый эндпоинт сервера `POST /api/v1/user-input-requests/:id/secret` (оно шифруется AES-256-GCM и привязывается к `SettingValue`).
   - Агент получает в ответ **только ссылку `{ secretRef: 'secret://<id>' }`** (или ошибку при отмене/таймауте). Эту ссылку можно сохранять в конфиге узла/настройке; в рантайме элемент расшифровывает её через `await ctx.secrets.get(ref)`.
5. Для других интерактивных шагов использовать подходящие виды `ask_user`: `TEXT`, `CONFIRM`, `CHOICE` (с непустым `options: [{ id, label }]`), `FOLDER_PICK`, `QR` (с `qrPayload`), `OAUTH_CONNECT`.

## 3. Строгие запреты безопасности

- **Никогда не вызывать `request_secret_value_for_test`** — этот инструмент всегда заблокирован (403); расшифрованные секреты агенту недоступны.
- **Никогда не запрашивать секрет через `kind: 'TEXT'`** и не просить пользователя вставлять ключ в обычный чат.
- **Не записывать секреты в код, тесты, `SKILL.md` или `config/settings/definitions/*.json`** (сканер диффа заблокирует публикацию). В юнит-тестах мокать `ctx.secrets.get`.
