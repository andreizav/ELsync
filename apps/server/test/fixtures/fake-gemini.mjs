#!/usr/bin/env node
/**
 * Фейковый бинарь `gemini` (V3-11c) для интеграционных тестов `CliAgentRunner` / `agent-jobs`.
 * - `--version` → `0.70.0-fake`.
 * - Пишет отчёт о вызове в `<cwd>/.elsync/fake-gemini-report.json`: argv, ИМЕНА переменных
 *   окружения (без значений), наличие и содержимое `.gemini/settings.json` (токен — только длина),
 *   содержимое политики из `--policy`.
 * - Режим задачи (`--approval-mode auto_edit`): создаёт `docs/gemini-note.md` и коммитит его.
 * - Печатает `-o stream-json` Gemini CLI: `init`, эхо `user`, дельты ассистента, `tool_use`,
 *   `tool_result`, `result` со `stats`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('0.70.0-fake\n');
  process.exit(0);
}

function flag(name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

const cwd = process.cwd();
const approvalMode = flag('--approval-mode');
const policyPath = flag('--policy');
const settingsPath = path.join(cwd, '.gemini', 'settings.json');
let settings = null;
if (existsSync(settingsPath)) {
  const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
  const elsync = parsed?.mcpServers?.elsync ?? null;
  settings = elsync
    ? {
        serverNames: Object.keys(parsed.mcpServers),
        command: elsync.command,
        trust: elsync.trust,
        apiUrl: elsync.env?.ELSYNC_API_URL ?? null,
        jobTokenLength: (elsync.env?.ELSYNC_JOB_TOKEN ?? '').length,
      }
    : { serverNames: Object.keys(parsed?.mcpServers ?? {}) };
}

const report = {
  argv,
  envKeys: Object.keys(process.env).sort(),
  approvalMode,
  model: flag('-m'),
  resume: flag('--resume'),
  prompt: flag('-p'),
  settings,
  policy: policyPath && existsSync(policyPath) ? readFileSync(policyPath, 'utf8') : null,
};
mkdirSync(path.join(cwd, '.elsync'), { recursive: true });
writeFileSync(
  path.join(cwd, '.elsync', 'fake-gemini-report.json'),
  JSON.stringify(report, null, 2),
);

const emit = (event) => process.stdout.write(`${JSON.stringify({ timestamp: 't', ...event })}\n`);

emit({ type: 'init', session_id: 'fake-gemini-session', model: flag('-m') ?? 'gemini-2.5-pro' });
emit({ type: 'message', role: 'user', content: report.prompt ?? '' });

if (approvalMode === 'auto_edit') {
  mkdirSync(path.join(cwd, 'docs'), { recursive: true });
  writeFileSync(path.join(cwd, 'docs', 'gemini-note.md'), '# Заметка Gemini CLI\n', 'utf8');
  execFileSync('git', ['add', 'docs/gemini-note.md'], { cwd });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Gemini Fake',
      '-c',
      'user.email=gemini@fake.local',
      'commit',
      '-m',
      'docs: gemini note',
    ],
    { cwd },
  );
  emit({ type: 'message', role: 'assistant', content: 'Создаю заметку. ', delta: true });
  emit({
    type: 'tool_use',
    tool_name: 'write_file',
    tool_id: 'call-1',
    parameters: { file_path: 'docs/gemini-note.md' },
  });
  emit({ type: 'tool_result', tool_id: 'call-1', status: 'success' });
  emit({ type: 'message', role: 'assistant', content: 'Заметка ', delta: true });
  emit({ type: 'message', role: 'assistant', content: 'добавлена.', delta: true });
} else {
  emit({ type: 'message', role: 'assistant', content: '{"reply":"Ответ ', delta: true });
  emit({ type: 'message', role: 'assistant', content: 'от Gemini CLI"}', delta: true });
}

emit({
  type: 'result',
  status: 'success',
  stats: {
    total_tokens: 420,
    input_tokens: 400,
    output_tokens: 20,
    cached: 100,
    duration_ms: 50,
    tool_calls: approvalMode === 'auto_edit' ? 1 : 0,
    models: { [flag('-m') ?? 'gemini-2.5-pro']: {} },
  },
});
