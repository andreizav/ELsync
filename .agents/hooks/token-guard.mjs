#!/usr/bin/env node
// Antigravity PreToolUse guard: blocks full reads of noisy/huge files to protect context window.
import { readFileSync } from 'node:fs';

const FORBIDDEN = [
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /(^|\/)\.angular\//,
  /(^|\/)apps\/server\/src\/generated\//,
  /(^|\/)\.venv\//,
  /(^|\/)reports\/ui\//,
];

const SLICE_REQUIRED = [/(^|\/)docs\/spec\.md$/, /(^|\/)docs\/v3-refactor-plan\.md$/, /(^|\/)docs\/archive\//];

try {
  const payload = JSON.parse(readFileSync(0, 'utf8') || '{}');
  const args = payload?.toolCall?.args ?? {};
  const rawPath = String(args.Path ?? args.AbsolutePath ?? '').replace(/\\/g, '/');

  if (FORBIDDEN.some((re) => re.test(rawPath))) {
    process.stdout.write(
      JSON.stringify({
        decision: 'deny',
        reason: 'Token diet: чтение шумных/сгенерированных артефактов запрещено. Используйте rg -n по исходникам.',
      }),
    );
    process.exit(0);
  }

  if (SLICE_REQUIRED.some((re) => re.test(rawPath))) {
    const start = Number(args.StartLine ?? 0);
    const end = Number(args.EndLine ?? 0);
    if (!start || !end || end - start > 180) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason:
            'Token diet: не читайте большую документацию целиком. Найдите раздел через `rg -n` или `pnpm ticket V3-NN`, затем укажите StartLine/EndLine (<=180 строк).',
        }),
      );
      process.exit(0);
    }
  }
} catch {
  // Fail-open on malformed input so IDE workflow never stalls.
}

process.stdout.write(JSON.stringify({ decision: 'allow' }));
