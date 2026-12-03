import { TestBed } from '@angular/core/testing';
import { modelProfileFor } from '@elsync/shared/console-core';
import type { ChatTargetOption } from '../../core/connected-models.service';
import { provideWebTest } from '../../testing/test-providers';
import { ModelPickerComponent } from './model-picker.component';

function cliOpt(agent: 'claude_cli' | 'gemini_cli', modelId?: string): ChatTargetOption {
  const source = agent === 'claude_cli' ? 'Claude CLI' : 'Antigravity CLI';
  return {
    key: `cli:${agent}:${modelId ?? ''}`,
    label: `${source}: ${modelId ?? 'default'}`,
    target: { type: 'cli', agent, ...(modelId && { modelId }) },
    modelName: modelId ?? `${source} default`,
    group: 'cli',
    contextWindow: 1_000_000,
    sourceKey: `cli:${agent}`,
    sourceLabel: source,
    ...(modelId ? { profile: modelProfileFor(modelId) } : { isDefault: true }),
  };
}

const OPTIONS: ChatTargetOption[] = [
  cliOpt('claude_cli'),
  cliOpt('claude_cli', 'claude-haiku-5-5'),
  cliOpt('claude_cli', 'claude-sonnet-5-5'),
  cliOpt('claude_cli', 'claude-opus-5-5'),
  cliOpt('gemini_cli'),
  cliOpt('gemini_cli', 'gemini-4-carbon-medium'),
  cliOpt('gemini_cli', 'gemini-4-neon-high'),
  {
    key: 'provider:p1:qwen3-8b',
    label: 'LM Studio: qwen3-8b',
    target: { type: 'provider', providerId: 'p1', modelId: 'qwen3-8b' },
    modelName: 'qwen3-8b',
    group: 'local',
    contextWindow: 32_768,
    sourceKey: 'provider:p1',
    sourceLabel: 'LM Studio',
    profile: modelProfileFor('qwen3-8b', { local: true }),
  },
];

describe('ModelPickerComponent — подразделы, класс, цена и контекст', () => {
  async function render(selectedKey = 'cli:claude_cli:claude-sonnet-5-5') {
    await TestBed.configureTestingModule({
      imports: [ModelPickerComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(ModelPickerComponent);
    fixture.componentRef.setInput('options', OPTIONS);
    fixture.componentRef.setInput('selectedKey', selectedKey);
    await fixture.whenStable();
    return fixture.componentInstance;
  }

  it('группирует по источнику и сортирует: по умолчанию → мощные → баланс → быстрые', async () => {
    const picker = await render();
    const groups = picker.groups();
    expect(groups.map((g) => g.key)).toEqual(['local', 'cli']);
    const cli = groups.find((g) => g.key === 'cli');
    expect(cli?.sections.map((s) => s.label)).toEqual(['Claude CLI', 'Antigravity CLI']);
    expect(cli?.sections[0]?.options.map((o) => o.key)).toEqual([
      'cli:claude_cli:',
      'cli:claude_cli:claude-opus-5-5',
      'cli:claude_cli:claude-sonnet-5-5',
      'cli:claude_cli:claude-haiku-5-5',
    ]);
    expect(cli?.sections[0]?.tiers).toEqual(['flagship', 'balanced', 'fast']);
  });

  it('при открытии раскрыт только подраздел выбранной модели; поиск и фильтр раскрывают всё', async () => {
    const picker = await render();
    picker.onOpened();
    expect(picker.compact()).toBe(true);
    expect(picker.isOpen('cli:claude_cli')).toBe(true);
    expect(picker.isOpen('cli:gemini_cli')).toBe(false);

    picker.toggleSection('cli:gemini_cli');
    expect(picker.isOpen('cli:gemini_cli')).toBe(true);

    picker.toggleTier('flagship');
    const keys = picker
      .groups()
      .flatMap((g) => g.sections.flatMap((s) => s.options.map((o) => o.key)));
    expect(keys).toEqual(['cli:claude_cli:claude-opus-5-5', 'cli:gemini_cli:gemini-4-neon-high']);
    expect(picker.isOpen('provider:p1')).toBe(true);

    picker.onClosed();
    picker.query.set('lm studio');
    expect(picker.groups().map((g) => g.key)).toEqual(['local']);
  });

  it('доступные классы для фильтра и шкала цены', async () => {
    const picker = await render();
    expect(picker.availableTiers()).toEqual(['flagship', 'balanced', 'fast', 'local']);
    expect(picker.costOn(3) + picker.costOff(3)).toBe('$$$');
    expect(picker.costOn(1)).toBe('$');
    expect(picker.costOff(1)).toBe('$$');
  });
});
