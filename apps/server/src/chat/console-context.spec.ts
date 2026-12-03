import { describe, expect, it } from 'vitest';
import { consoleContextForPrompt, focusedWorkflowId } from './console-context.js';

const WF = '01937a5e-0001-7000-8000-000000000001';
const WF2 = '01937a5e-0001-7000-8000-000000000002';

describe('consoleContextForPrompt (V3-11a)', () => {
  it('без контекста — null; с контекстом — поверхность с подсказкой и ссылками', () => {
    expect(consoleContextForPrompt(undefined)).toBeNull();
    expect(
      consoleContextForPrompt({ surface: 'settings', scopeType: 'PROJECT', section: 'providers' }),
    ).toEqual({
      surface: 'settings',
      scopeType: 'PROJECT',
      hint: 'настройки',
      section: 'providers',
    });
  });

  it('фокус: сценарий треда важнее сценария экрана, PROJECT не фокусирует', () => {
    const node = { surface: 'node', scopeType: 'NODE', workflowId: WF, nodeId: 'n1' } as const;
    expect(focusedWorkflowId(undefined, node)).toBe(WF);
    expect(focusedWorkflowId(WF2, node)).toBe(WF2);
    expect(
      focusedWorkflowId(undefined, { surface: 'overview', scopeType: 'PROJECT' }),
    ).toBeUndefined();
  });
});
