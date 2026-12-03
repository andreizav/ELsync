import { LAB_SECTIONS, effectiveLabState, labSectionKey, parseLabState } from './lab-sections';

describe('lab-sections', () => {
  const section = (id: string) => {
    const found = LAB_SECTIONS.find((s) => s.id === id);
    if (!found) throw new Error(id);
    return found;
  };

  it('id секций уникальны, у каждой есть populated', () => {
    expect(new Set(LAB_SECTIONS.map((s) => s.id)).size).toBe(LAB_SECTIONS.length);
    for (const s of LAB_SECTIONS) expect(s.states).toContain('populated');
  });

  it('неподдерживаемое состояние и API-секции без mock → populated', () => {
    expect(effectiveLabState(section('workflow-tree'), 'error', true)).toBe('populated');
    expect(effectiveLabState(section('workflow-tree'), 'empty', true)).toBe('empty');
    expect(effectiveLabState(section('run-step-log'), 'error', true)).toBe('error');
    expect(effectiveLabState(section('run-step-log'), 'error', false)).toBe('populated');
  });

  it('разбирает состояние из query и строит ключ i18n', () => {
    expect(parseLabState('loading')).toBe('loading');
    expect(parseLabState('bogus')).toBe('populated');
    expect(parseLabState(null)).toBe('populated');
    expect(labSectionKey('run-step-log')).toBe('LAB.SECTION.RUN_STEP_LOG');
  });
});
