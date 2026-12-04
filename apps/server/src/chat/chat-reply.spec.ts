import { describe, expect, it } from 'vitest';
import { extractChatAssistantReply } from './chat-reply.js';

describe('extractChatAssistantReply — openScreen (V3-11a)', () => {
  it('валидный раздел настроек → экран пульта', () => {
    expect(
      extractChatAssistantReply(
        { reply: 'Открыл форму', openScreen: { kind: 'settings', section: 'providers' } },
        '',
      ),
    ).toEqual({ reply: 'Открыл форму', screen: { kind: 'settings', section: 'providers' } });
  });

  it('экран с id сущности или неизвестный раздел не предлагается, ответ сохраняется', () => {
    for (const openScreen of [
      { kind: 'settings', section: 'secrets' },
      {
        kind: 'node',
        workflowId: '01937a5e-0001-7000-8000-000000000001',
        nodeId: 'n',
        nodeKey: 'k',
      },
      'settings',
    ]) {
      expect(extractChatAssistantReply({ reply: 'Ок', openScreen }, '')).toEqual({ reply: 'Ок' });
    }
  });

  it('текст без JSON — как раньше', () => {
    expect(extractChatAssistantReply(undefined, '  просто текст ')).toEqual({
      reply: 'просто текст',
    });
  });

  it('workPrompt со списком задач разбирается из объекта и из ```json блока CLI', () => {
    const payload = {
      reply: 'Подготовил план изменений.',
      workPrompt: {
        title: 'Обновить кнопку отправки',
        tasks: ['Поправить шаблон композера', 'Обновить unit-тест'],
        prompt: 'Измени chat-composer.component.ts и добавь проверку в spec.',
      },
    };
    expect(
      extractChatAssistantReply(undefined, '```json\n' + JSON.stringify(payload) + '\n```'),
    ).toEqual({
      reply: 'Подготовил план изменений.',
      workPrompt: payload.workPrompt,
    });
  });
});
