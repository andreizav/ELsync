// Сторож production-бандла (V3-01): dev-only `/lab` и mock-API не должны попасть в `ng build`.
// Запускается после production-сборки (`pnpm --filter web build`); ненулевой код = сборка красная.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../dist/web/browser', import.meta.url)));
/** Маркеры: селектор LabPageComponent, заголовок mock-API, класс стенда, ключ конфигурации стенда. */
const FORBIDDEN = ['els-lab-page', 'x-elsync-mock', 'MockBackend', '__ELSYNC_MOCK__'];

if (!existsSync(join(root, 'index.html'))) {
  console.error(`check-prod-bundle: нет сборки ${root}`);
  process.exit(1);
}

const files = readdirSync(root, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.js'));
const leaks = [];
for (const file of files) {
  const text = readFileSync(join(root, file), 'utf8');
  for (const marker of FORBIDDEN) if (text.includes(marker)) leaks.push(`${file}: ${marker}`);
}

if (leaks.length > 0) {
  console.error('check-prod-bundle: dev-only код в production-бандле:\n  ' + leaks.join('\n  '));
  process.exit(1);
}
console.log(`check-prod-bundle: ok (${files.length} js-файлов без /lab и mock-API)`);
