#!/usr/bin/env node
/**
 * Фейковый бинарь Antigravity CLI `agy` для интеграционных тестов `CliAgentRunner` / `agent-jobs`.
 * - `--version` → `1.5.20`.
 * - Пишет отчёт о вызове в `<cwd>/.elsync/fake-agy-report.json`: argv, envKeys, сессионные
 *   `--settings` и наличие `<cwd>/.agents/mcp_config.json` (токен — только длина).
 * - В режиме `--mode accept-edits` создаёт `docs/agy-note.md` и коммитит его.
 * - Печатает `--output-format stream-json` Antigravity CLI (`event: init | step_update | result`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('1.5.20\n');
  process.exit(0);
}

if (argv[0] === 'models') {
  process.stdout.write(
    [
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
      'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    ].join('\n') + '\n',
  );
  process.exit(0);
}

function flag(name) {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

const cwd = process.cwd();
const mode = flag('--mode');
const model = flag('--model');
const prompt = flag('--prompt') ?? flag('-p');
const rawSettings = flag('--settings');
const sessionSettings = rawSettings ? JSON.parse(rawSettings) : null;

const mcpConfigPath = path.join(cwd, '.agents', 'mcp_config.json');
let mcpConfig = null;
if (existsSync(mcpConfigPath)) {
  const parsed = JSON.parse(readFileSync(mcpConfigPath, 'utf8'));
  const elsync = parsed?.mcpServers?.elsync ?? null;
  mcpConfig = elsync
    ? {
        serverNames: Object.keys(parsed.mcpServers),
        command: elsync.command,
        apiUrl: elsync.env?.ELSYNC_API_URL ?? null,
        jobTokenLength: (elsync.env?.ELSYNC_JOB_TOKEN ?? '').length,
      }
    : { serverNames: Object.keys(parsed?.mcpServers ?? {}) };
}

const report = {
  argv,
  envKeys: Object.keys(process.env).sort(),
  mode,
  model,
  prompt,
  sessionSettings,
  mcpConfig,
};
mkdirSync(path.join(cwd, '.elsync'), { recursive: true });
writeFileSync(path.join(cwd, '.elsync', 'fake-agy-report.json'), JSON.stringify(report, null, 2));

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

emit({
  event: 'init',
  conversation_id: 'fake-agy-conv-1',
  init: {
    cwd,
    tools: ['view_file', 'write_to_file', 'run_command'],
    permission_mode: 'request-review',
    ...(model ? { model } : {}),
  },
});

let responseText;
if (mode === 'accept-edits') {
  mkdirSync(path.join(cwd, 'docs'), { recursive: true });
  writeFileSync(path.join(cwd, 'docs', 'agy-note.md'), '# Заметка Antigravity CLI\n', 'utf8');
  execFileSync('git', ['add', 'docs/agy-note.md'], { cwd });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Agy Fake',
      '-c',
      'user.email=agy@fake.local',
      'commit',
      '-m',
      'docs: agy note',
    ],
    { cwd },
  );
  emit({
    event: 'step_update',
    step_update: {
      conversation_id: 'fake-agy-conv-1',
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'agent_response',
      text_delta: 'Пишу заметку. ',
    },
  });
  emit({
    event: 'step_update',
    step_update: {
      conversation_id: 'fake-agy-conv-1',
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'write_to_file',
      tool_info: { name: 'write_to_file', parameters: { Path: 'docs/agy-note.md' }, output: 'ok' },
    },
  });
  emit({
    event: 'step_update',
    step_update: {
      conversation_id: 'fake-agy-conv-1',
      step_index: 3,
      state: 'DONE',
      step_type: 'agent_response',
      text_delta: 'Заметка agy готова.',
    },
  });
  responseText = 'Пишу заметку. Заметка agy готова.\n';
} else {
  responseText = '{"reply":"Ответ от Antigravity CLI (agy)"}';
  emit({
    event: 'step_update',
    step_update: {
      conversation_id: 'fake-agy-conv-1',
      step_index: 1,
      state: 'DONE',
      step_type: 'agent_response',
      text_delta: responseText,
    },
  });
}

emit({
  event: 'result',
  result: {
    conversation_id: 'fake-agy-conv-1',
    status: 'SUCCESS',
    response: responseText,
    duration_seconds: 0.25,
    num_turns: 1,
    usage: {
      input_tokens: 510,
      output_tokens: 35,
      thinking_tokens: 10,
      cache_read_tokens: 120,
      total_tokens: 545,
    },
  },
});
