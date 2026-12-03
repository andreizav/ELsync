import en from './en.json';
import ru from './ru.json';

/**
 * Сторож словаря V3 (V3-02): видимые строки интерфейса не содержат упразднённых терминов V2.
 * Проверяются только значения — ключи i18n (`ROUTINE`, `ELEMENT_KIND`…) переименовываются в V3-07.
 * Соответствие: рутина → сценарий, источник → триггер, манипулятор → действие,
 * приёмник → доставка, элемент → узел (spec §1.2).
 */
const FORBIDDEN: Record<'ru' | 'en', RegExp[]> = {
  ru: [/рутин/i, /манипулятор/i, /трансформатор/i, /приёмник/i, /приемник/i],
  en: [/routine/i, /manipulator/i, /receiver/i, /transformer/i],
};

function leaves(obj: Record<string, unknown>, prefix = ''): [string, string][] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') return [[path, value] as [string, string]];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return leaves(value as Record<string, unknown>, path);
    }
    throw new Error(`Неожиданное значение перевода по ключу ${path}`);
  });
}

describe('i18n: словарь V3 в значениях переводов', () => {
  const dictionaries = { ru, en } as Record<'ru' | 'en', Record<string, unknown>>;
  const allPatterns = [...FORBIDDEN.ru, ...FORBIDDEN.en];

  for (const lang of ['ru', 'en'] as const) {
    it(`${lang}.json не содержит старых терминов V2`, () => {
      const offenders = leaves(dictionaries[lang])
        .filter(([, value]) => allPatterns.some((re) => re.test(value)))
        .map(([key, value]) => `${key}: ${value}`);
      expect(offenders).toEqual([]);
    });
  }

  it('ключи ru.json и en.json совпадают на 100 %', () => {
    const keys = (lang: 'ru' | 'en') =>
      leaves(dictionaries[lang])
        .map(([k]) => k)
        .sort();
    expect(keys('ru')).toEqual(keys('en'));
  });

  it('сторож действительно ловит старые термины', () => {
    const sample = { A: 'Создать рутину', B: { C: 'Add receiver' }, D: 'Приемник' };
    const offenders = leaves(sample).filter(([, v]) => allPatterns.some((re) => re.test(v)));
    expect(offenders.map(([k]) => k)).toEqual(['A', 'B.C', 'D']);
  });
});
