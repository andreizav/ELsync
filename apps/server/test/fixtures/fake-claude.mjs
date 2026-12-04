#!/usr/bin/env node
/**
 * Фейковый бинарь `claude` для тестов T08b (`CliAgentRunner`, `agent-jobs`, MCP-шлюз).
 * - Поддерживает `--version` / `-v`.
 * - Записывает `argv`, `pid` и ТОЛЬКО ИМЕНА переменных окружения (без значений) в `.elsync/fake-claude-invocations.json`.
 * - Печатает `stream-json` события (`system/init`, `assistant`, `result`) на stdout.
 * - Расширяется сценариями в таблице `SCENARIOS` (в т.ч. Фаза 3 — вызов `elsync-mcp`).
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('2.1.330-fake (Claude Code)\n');
  process.exitCode = 0;
}

function parseCliArgs(args) {
  let prompt = '';
  let resumeSessionId = null;
  let modelId = null;
  let mcpConfigPath = null;
  let permissionMode = null;
  let allowedTools = null;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '--') {
      prompt = args.slice(i + 1).join(' ');
      break;
    }
    if (
      (token === '-p' || token === '--print') &&
      i + 1 < args.length &&
      !args[i + 1].startsWith('-')
    ) {
      prompt = args[i + 1];
      i++;
      continue;
    }
    if ((token === '--resume' || token === '-r') && i + 1 < args.length) {
      resumeSessionId = args[i + 1];
      i++;
      continue;
    }
    if (token === '--model' && i + 1 < args.length) {
      modelId = args[i + 1];
      i++;
      continue;
    }
    if (token === '--mcp-config' && i + 1 < args.length) {
      mcpConfigPath = args[i + 1];
      i++;
      continue;
    }
    if (token === '--permission-mode' && i + 1 < args.length) {
      permissionMode = args[i + 1];
      i++;
      continue;
    }
    if (token === '--allowedTools' && i + 1 < args.length) {
      allowedTools = args[i + 1];
      i++;
      continue;
    }
    if (
      (token === '--output-format' ||
        token === '--disallowedTools' ||
        token === '--append-system-prompt') &&
      i + 1 < args.length
    ) {
      i++;
      continue;
    }
  }

  return { prompt, resumeSessionId, modelId, mcpConfigPath, permissionMode, allowedTools };
}

function extractTag(prompt, prefix) {
  const re = new RegExp(`\\[${prefix}:([^\\]]+)\\]`);
  const match = re.exec(prompt);
  return match ? match[1] : null;
}

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function emitRaw(line) {
  process.stdout.write(`${line}\n`);
}

function recordInvocation(parsed) {
  // В режиме `plan` (CHAT_ONLY) запрещено писать в cwd (main-репозиторий) — пишем шпиона в HOME.
  const recordPath =
    parsed.permissionMode === 'plan'
      ? path.join(
          process.env['HOME'] || process.cwd(),
          '.elsync-test',
          'fake-claude-plan-invocations.json',
        )
      : path.join(process.cwd(), '.elsync', 'fake-claude-invocations.json');
  mkdirSync(path.dirname(recordPath), { recursive: true });
  let history = [];
  if (existsSync(recordPath)) {
    try {
      const existing = JSON.parse(readFileSync(recordPath, 'utf8'));
      if (Array.isArray(existing)) history = existing;
    } catch {
      history = [];
    }
  }
  history.push({
    pid: process.pid,
    argv,
    envNames: Object.keys(process.env).sort(),
    cwd: process.cwd(),
    prompt: parsed.prompt,
    resumeSessionId: parsed.resumeSessionId,
    modelId: parsed.modelId,
    mcpConfigPath: parsed.mcpConfigPath,
    permissionMode: parsed.permissionMode,
    allowedTools: parsed.allowedTools,
    timestamp: new Date().toISOString(),
  });
  writeFileSync(recordPath, JSON.stringify(history, null, 2), 'utf8');
}

function parseMcpConfig(mcpConfigPath) {
  if (!mcpConfigPath || !existsSync(mcpConfigPath)) return null;
  return JSON.parse(readFileSync(mcpConfigPath, 'utf8'));
}

function createStdioMcpClient(serverSpec, cwd) {
  const child = spawn(serverSpec.command, serverSpec.args ?? [], {
    cwd,
    env: { ...process.env, ...(serverSpec.env ?? {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  let buffer = '';
  let stderrTail = '';
  const pending = new Map();

  const rejectAll = (reason) => {
    for (const entry of pending.values()) {
      entry.reject(reason);
    }
    pending.clear();
  };

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && pending.has(msg.id)) {
            const entry = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
            } else {
              entry.resolve(msg.result);
            }
          }
        } catch (err) {
          rejectAll(err);
        }
      }
      nl = buffer.indexOf('\n');
    }
  });

  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
  });

  child.on('error', (err) => rejectAll(err));
  child.on('close', (code) => {
    if (pending.size > 0) {
      rejectAll(new Error(`MCP process exited (${String(code)}) before response: ${stderrTail}`));
    }
  });

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      child.stdin.end();
      await new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          resolve();
        }, 2000);
        timer.unref();
        child.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

/**
 * Таблица сценариев; Фаза 3 может добавить сюда сценарий `mcp` / `ask_user`,
 * используя `ctx.parseMcpConfig()` и `ctx.emit()`.
 */
const SCENARIOS = {
  async default(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Edit', 'Write'],
    });
    const replyText = ctx.resumeSessionId
      ? `Resumed (${ctx.resumeSessionId}): ${ctx.prompt}`
      : `Completed: ${ctx.prompt}`;
    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: [{ type: 'text', text: replyText }],
      },
    });
    ctx.emitResult({ resultText: replyText });
  },

  async write_file(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Edit', 'Write'],
    });
    const relPath = extractTag(ctx.prompt, 'write') ?? 'docs/fake-output.md';
    const absPath = path.resolve(ctx.cwd, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, `# Generated by fake-claude\n\nPrompt: ${ctx.prompt}\n`, 'utf8');

    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_write_1',
            name: 'Write',
            input: { file_path: relPath },
          },
          { type: 'text', text: `Wrote ${relPath}` },
        ],
      },
    });
    ctx.emitResult({ resultText: `Wrote ${relPath}` });
  },

  async chat_file_write(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Edit', 'Write'],
    });
    const relPath =
      extractTag(ctx.prompt, 'write') ??
      (ctx.prompt.includes('[variant:outside]') ? 'apps/server/src/x.ts' : 'docs/x.md');
    const absPath = path.resolve(ctx.cwd, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    const fileContent = relPath.endsWith('.ts')
      ? `export const chatGenerated = '${ctx.resumeSessionId ?? 'initial'}';\n`
      : `# Chat File Write\n\nGenerated in session ${ctx.sessionId}: ${ctx.prompt}\n`;
    writeFileSync(absPath, fileContent, 'utf8');

    const replyText = ctx.resumeSessionId
      ? `Обновлён файл ${relPath} (resume ${ctx.resumeSessionId})`
      : `Создан файл ${relPath}`;

    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_chat_write_1',
            name: 'Write',
            input: { file_path: relPath },
          },
          { type: 'text', text: replyText },
        ],
      },
    });
    ctx.emitResult({ resultText: replyText });
  },

  async chat_only(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Glob', 'Grep'],
    });
    const replyText = `Read-only CLI answer (mode=${ctx.permissionMode ?? 'unknown'}, model=${ctx.modelId ?? 'default'})`;
    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: [{ type: 'text', text: replyText }],
      },
    });
    ctx.emitResult({ resultText: replyText });
  },

  async work_plan(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Glob', 'Grep'],
    });
    const targetWrite = extractTag(ctx.prompt, 'target_write') ?? 'apps/web/src/work-a.ts';
    const replyJson = JSON.stringify({
      reply: `Подготовлен план изменений (mode=${ctx.permissionMode ?? 'unknown'})`,
      workPrompt: {
        title: `Изменить ${targetWrite}`,
        tasks: [`Обновить ${targetWrite}`, 'Проверить сборку и тесты'],
        prompt: `Примени правку [scenario:chat_file_write] [write:${targetWrite}]`,
      },
    });
    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: [{ type: 'text', text: replyJson }],
      },
    });
    ctx.emitResult({ resultText: replyJson });
  },

  async unknown_events(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
    });
    ctx.emitRaw('not valid json from future cli version');
    ctx.emit({ type: 'future_event_v99', detail: { nested: true } });
    ctx.emit({ type: 'rate_limit_event', status: 'allowed' });
    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: 'msg_unknown_ok',
        role: 'assistant',
        content: [{ type: 'text', text: 'Handled unknown events' }],
      },
    });
    ctx.emitResult({ resultText: 'Handled unknown events' });
  },

  async fail(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
    });
    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: 'msg_fail',
        role: 'assistant',
        content: [{ type: 'text', text: 'Simulated CLI error' }],
      },
    });
    ctx.emitResult({ resultText: 'Simulated CLI error', isError: true });
    process.exitCode = 1;
  },

  async timeout(ctx) {
    if (ctx.prompt.includes('[ignore-sigterm]')) {
      process.on('SIGTERM', () => {
        // Игнорируем SIGTERM для проверки эскалации до SIGKILL
      });
    }
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
    });
    ctx.emit({
      type: 'assistant',
      session_id: ctx.sessionId,
      message: {
        id: 'msg_hang',
        role: 'assistant',
        content: [{ type: 'text', text: 'Hanging forever...' }],
      },
    });
    const keepAlive = setInterval(() => {}, 60_000);
    await new Promise((resolve) => {
      process.once('SIGTERM', () => {
        if (!ctx.prompt.includes('[ignore-sigterm]')) {
          clearInterval(keepAlive);
          resolve();
        }
      });
    });
  },

  /**
   * Playwright e2e T10 (обёртка fake-claude-e2e.mjs): сценарий выбирается по тексту промпта.
   * - «Telegram» — Сценарий 4: INSTRUCTIONS → SECRET → define_setting;
   * - «запускай при добавлении» — чат узла: в граф добавляется DRIVE_CHANGES-триггер;
   * - иначе — Сценарий 1: граф gdrive.folder.source → image.grayscale → gdrive.folder.receiver.
   */
  async e2e_auto(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: [
        'Read',
        'Edit',
        'Write',
        'mcp__elsync__update_workflow_graph',
        'mcp__elsync__update_routine_graph',
        'mcp__elsync__ask_user',
      ],
    });
    const server = ctx.parseMcpConfig()?.mcpServers?.elsync;
    if (!server) throw new Error('нет mcpServers.elsync в .elsync/mcp.json');
    const client = createStdioMcpClient(server, ctx.cwd);
    const say = (text) =>
      ctx.emit({
        type: 'assistant',
        session_id: ctx.sessionId,
        message: {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'assistant',
          content: [{ type: 'text', text }],
        },
      });
    const call = async (name, args) => {
      const result = await client.request('tools/call', { name, arguments: args });
      if (result?.isError) throw new Error(`${name}: ${result?.content?.[0]?.text ?? 'ошибка'}`);
      return result;
    };
    const graphFile = path.join(ctx.cwd, '.elsync', 'e2e-graph.json');
    try {
      await client.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake-claude-e2e', version: '1.0.0' },
      });
      client.notify('notifications/initialized', {});
      let summary;

      if (/telegram/i.test(ctx.prompt)) {
        await call('ask_user', {
          kind: 'INSTRUCTIONS',
          title: 'Как получить токен Telegram-бота',
          body: '1. Откройте @BotFather\n2. Отправьте /newbot\n3. Скопируйте токен',
          timeoutMin: 10,
        });
        await call('ask_user', {
          kind: 'SECRET',
          title: 'Токен Telegram-бота',
          body: 'Вставьте токен от @BotFather',
          settingKey: 'telegram.botToken',
          timeoutMin: 10,
        });
        await call('define_setting', {
          key: 'telegram.botToken',
          group: 'telegram',
          label: { ru: 'Токен Telegram-бота', en: 'Telegram bot token' },
          type: 'secret',
          required: true,
          origin: 'GENERATED',
        });
        summary = 'Поле telegram.botToken добавлено в Настройки → Дополнительные';
      } else if (/запускай при добавлении/i.test(ctx.prompt) && existsSync(graphFile)) {
        const graph = JSON.parse(readFileSync(graphFile, 'utf8'));
        const source = graph.nodes.find((n) => n.nodeType === 'gdrive.folder.trigger');
        source.activation = { mode: 'poll', pollSec: 60 };
        await call('update_workflow_graph', { graph });
        writeFileSync(graphFile, JSON.stringify(graph), 'utf8');
        summary = 'Добавлен триггер DRIVE_CHANGES: сценарий запускается при появлении нового фото';
      } else {
        const account = 'google:e2e@example.com';
        const node = (nodeType, label, config, x) => ({
          id: randomUUID(),
          nodeType,
          nodeVersion: '1.0.0',
          label,
          config,
          ...(nodeType.endsWith('.trigger') ? { activation: { mode: 'manual' } } : {}),
          contextMode: 'result_only',
          status: 'DEMO',
          approved: false,
          position: { x, y: 80 },
        });
        const src = node(
          'gdrive.folder.trigger',
          'GDrive: Фото',
          { accountId: account, folderId: 'e2e-photos' },
          40,
        );
        const bw = node(
          'image.grayscale.action',
          'Ч/б (sharp)',
          { provider: 'local', nameTemplate: '{name}_bw{ext}' },
          340,
        );
        const dst = node(
          'gdrive.folder.destination',
          'GDrive: Фото ЧБ',
          { accountId: account, folderId: 'e2e-photos-bw' },
          640,
        );
        const graph = {
          schemaVersion: 2,
          nodes: [src, bw, dst],
          edges: [
            { id: randomUUID(), from: src.id, fromPort: 'main', to: bw.id, toPort: 'main' },
            { id: randomUUID(), from: bw.id, to: dst.id, toPort: 'main' },
          ],
        };
        await call('update_workflow_graph', { graph });
        mkdirSync(path.dirname(graphFile), { recursive: true });
        writeFileSync(graphFile, JSON.stringify(graph), 'utf8');
        // Правка в allowlist, чтобы у ветки был коммит для merge.
        const notes = path.join(ctx.cwd, 'apps', 'server', 'src', 'nodes', 'E2E_NOTES.md');
        mkdirSync(path.dirname(notes), { recursive: true });
        writeFileSync(notes, '# Ч/б фото\nСобрано фейковым CLI для e2e.\n', 'utf8');
        summary =
          'Граф собран: gdrive.folder.trigger → image.grayscale.action → gdrive.folder.destination';
      }
      say(summary);
      ctx.emitResult({ resultText: summary });
    } finally {
      await client.close();
    }
  },

  async mcp_ask_user_secret(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Edit', 'Write', 'mcp__elsync__ask_user'],
    });

    const mcpConfig = ctx.parseMcpConfig();
    const elsyncServer = mcpConfig?.mcpServers?.elsync;
    if (!elsyncServer) {
      throw new Error('Отсутствует конфигурация mcpServers.elsync в .elsync/mcp.json');
    }

    const client = createStdioMcpClient(elsyncServer, ctx.cwd);
    try {
      const initResult = await client.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake-claude', version: '1.0.0' },
      });
      client.notify('notifications/initialized', {});

      const listResult = await client.request('tools/list', {});
      const askArgs = {
        kind: 'SECRET',
        title: 'Секрет для теста MCP',
        body: 'Введите значение секрета',
        settingKey: extractTag(ctx.prompt, 'settingKey') ?? 'test.mcp.apiKey',
        timeoutMin: 5,
      };

      ctx.emit({
        type: 'assistant',
        session_id: ctx.sessionId,
        message: {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_ask_user_1',
              name: 'mcp__elsync__ask_user',
              input: askArgs,
            },
          ],
        },
      });

      const askResult = await client.request('tools/call', {
        name: 'ask_user',
        arguments: askArgs,
      });

      const resultFile = path.join(ctx.cwd, '.elsync', 'fake-claude-mcp-result.json');
      mkdirSync(path.dirname(resultFile), { recursive: true });
      writeFileSync(
        resultFile,
        JSON.stringify(
          {
            initialize: initResult,
            tools: Array.isArray(listResult?.tools) ? listResult.tools.map((t) => t.name) : [],
            askUserResult: askResult,
          },
          null,
          2,
        ),
        'utf8',
      );

      const summaryText = `ask_user resolved: ${askResult?.content?.[0]?.text ?? 'ok'}`;
      ctx.emit({
        type: 'assistant',
        session_id: ctx.sessionId,
        message: {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'assistant',
          content: [{ type: 'text', text: summaryText }],
        },
      });
      ctx.emitResult({ resultText: summaryText });
    } finally {
      await client.close();
    }
  },

  async delegate_doc(ctx) {
    ctx.emit({
      type: 'system',
      subtype: 'init',
      cwd: ctx.cwd,
      session_id: ctx.sessionId,
      model: ctx.modelId ?? 'claude-sonnet-fake',
      tools: ['Read', 'Write', 'mcp__elsync__delegate'],
    });

    const mcpConfig = ctx.parseMcpConfig();
    const elsyncServer = mcpConfig?.mcpServers?.elsync;
    if (!elsyncServer) {
      throw new Error('Отсутствует конфигурация mcpServers.elsync в .elsync/mcp.json');
    }

    const client = createStdioMcpClient(elsyncServer, ctx.cwd);
    try {
      await client.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake-claude', version: '1.0.0' },
      });
      client.notify('notifications/initialized', {});

      const delegateRes = await client.request('tools/call', {
        name: 'delegate',
        arguments: {
          task: 'Суммаризируй README проекта в JSON { summary }',
          tool: 'summarize',
          startTier: 1,
          files: ['README.md'],
          outputSchema: {
            type: 'object',
            required: ['summary'],
            properties: { summary: { type: 'string', minLength: 1 } },
            additionalProperties: false,
          },
        },
      });

      const structured = delegateRes?.structuredContent ?? {};
      const relPath = extractTag(ctx.prompt, 'write') ?? 'docs/v3-19-summary.md';
      const absPath = path.resolve(ctx.cwd, relPath);
      mkdirSync(path.dirname(absPath), { recursive: true });
      writeFileSync(
        absPath,
        `# V3-19 Summary\n\nTier: ${structured.tier ?? 'unknown'}\n${JSON.stringify(structured.data ?? {})}\n`,
        'utf8',
      );

      const resultText = `Готово: ${relPath} (tier=${structured.tier ?? 'n/a'})`;
      ctx.emit({
        type: 'assistant',
        session_id: ctx.sessionId,
        message: {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'assistant',
          content: [{ type: 'text', text: resultText }],
        },
      });
      ctx.emitResult({ resultText });
    } finally {
      await client.close();
    }
  },
};

async function main() {
  const parsed = parseCliArgs(argv);
  recordInvocation(parsed);

  const scenarioName =
    process.env['FAKE_CLAUDE_SCENARIO']?.trim() ||
    extractTag(parsed.prompt, 'scenario') ||
    'default';

  const sessionId = extractTag(parsed.prompt, 'session') || parsed.resumeSessionId || randomUUID();
  const costTag = extractTag(parsed.prompt, 'cost');
  const costUsd = costTag !== null && Number.isFinite(Number(costTag)) ? Number(costTag) : 0.0042;
  const effectiveModel = parsed.modelId ?? 'claude-sonnet-fake';

  const ctx = {
    argv,
    cwd: process.cwd(),
    prompt: parsed.prompt,
    sessionId,
    resumeSessionId: parsed.resumeSessionId,
    modelId: parsed.modelId,
    mcpConfigPath: parsed.mcpConfigPath,
    permissionMode: parsed.permissionMode,
    allowedTools: parsed.allowedTools,
    emit,
    emitRaw,
    parseMcpConfig: () => parseMcpConfig(parsed.mcpConfigPath),
    emitResult({ resultText, isError = false }) {
      emit({
        type: 'result',
        subtype: isError ? 'error' : 'success',
        is_error: isError,
        duration_ms: 15,
        num_turns: 1,
        result: resultText,
        session_id: sessionId,
        total_cost_usd: costUsd,
        usage: {
          input_tokens: 150,
          cache_creation_input_tokens: 20,
          cache_read_input_tokens: 30,
          output_tokens: 60,
        },
        modelUsage: {
          [effectiveModel]: {
            inputTokens: 150,
            outputTokens: 60,
            cacheReadInputTokens: 30,
            cacheCreationInputTokens: 20,
            costUSD: costUsd,
          },
        },
      });
    },
  };

  const handler = SCENARIOS[scenarioName] ?? SCENARIOS.default;
  await handler(ctx);
}

if (!argv.includes('--version') && !argv.includes('-v')) {
  main().catch((error) => {
    process.stderr.write(
      `fake-claude error: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
