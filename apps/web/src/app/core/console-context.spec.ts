import { ConsoleContextSchema } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { consoleContextFromUrl, withNodeFocus } from './console-context';

const WF = '01937a5e-0001-7000-8000-000000000001';
const JOB = '01937a5e-0002-7000-8000-000000000002';

describe('consoleContextFromUrl (V3-11a)', () => {
  it.each([
    ['/', { surface: 'overview', scopeType: 'PROJECT' }],
    ['/workflows', { surface: 'workflows', scopeType: 'PROJECT' }],
    [`/workflows/${WF}`, { surface: 'workflow', scopeType: 'WORKFLOW', workflowId: WF }],
    ['/workflows/not-a-uuid', { surface: 'workflows', scopeType: 'PROJECT' }],
    ['/alerts', { surface: 'alerts', scopeType: 'PROJECT' }],
    ['/devices', { surface: 'devices', scopeType: 'PROJECT' }],
    ['/archive', { surface: 'archive', scopeType: 'PROJECT' }],
    ['/settings', { surface: 'settings', scopeType: 'PROJECT', section: 'providers' }],
    ['/settings?tab=cli', { surface: 'settings', scopeType: 'PROJECT', section: 'cli' }],
    ['/settings?tab=hack', { surface: 'settings', scopeType: 'PROJECT', section: 'providers' }],
    [`/jobs/${JOB}`, { surface: 'job', scopeType: 'PROJECT', entityId: JOB }],
    ['/lab', { surface: 'overview', scopeType: 'PROJECT' }],
  ])('%s', (url, expected) => {
    const ctx = consoleContextFromUrl(url);
    expect(ctx).toEqual(expected);
    expect(ConsoleContextSchema.safeParse(ctx).success).toBe(true);
  });

  it('фокус узла: NODE ↔ WORKFLOW', () => {
    const base = consoleContextFromUrl(`/workflows/${WF}`);
    const node = withNodeFocus(WF, 'wa-1');
    expect(node).toEqual({ surface: 'node', scopeType: 'NODE', workflowId: WF, nodeId: 'wa-1' });
    expect(ConsoleContextSchema.safeParse(node).success).toBe(true);
    expect(withNodeFocus(WF, null)).toEqual(base);
  });
});
