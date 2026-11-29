import en from './en.json';
import ru from './ru.json';

function collectLeafEntries(obj: Record<string, unknown>, prefix = ''): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      entries.set(path, value);
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [childPath, childValue] of collectLeafEntries(
        value as Record<string, unknown>,
        path,
      )) {
        entries.set(childPath, childValue);
      }
    } else {
      throw new Error(`Неожиданное значение перевода по ключу ${path}`);
    }
  }
  return entries;
}

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{\{\s*[\w.]+\s*\}\}/g) ?? [];
  return matches.map((m) => m.replace(/\s+/g, '')).sort();
}

describe('i18n dictionaries parity (ru.json <-> en.json)', () => {
  const ruEntries = collectLeafEntries(ru as Record<string, unknown>);
  const enEntries = collectLeafEntries(en as Record<string, unknown>);

  it('содержат одинаковый набор ключей', () => {
    const ruKeys = [...ruEntries.keys()].sort();
    const enKeys = [...enEntries.keys()].sort();
    expect(ruKeys).toEqual(enKeys);
  });

  it('не содержат пустых строк и сохраняют одинаковые плейсхолдеры', () => {
    for (const [key, ruVal] of ruEntries) {
      const enVal = enEntries.get(key);
      expect(ruVal.trim().length, `ru:${key}`).toBeGreaterThan(0);
      expect(enVal?.trim().length ?? 0, `en:${key}`).toBeGreaterThan(0);
      expect(extractPlaceholders(ruVal), `placeholders:${key}`).toEqual(
        extractPlaceholders(enVal ?? ''),
      );
    }
  });
});
