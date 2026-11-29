import { describe, expect, it } from 'vitest';
import { bindHostWarning } from './bind-host.js';

describe('bindHostWarning', () => {
  it.each([undefined, '', '127.0.0.1', 'localhost', '::1', ' 127.0.0.1 '])(
    'молчит для loopback: %j',
    (value) => {
      expect(bindHostWarning(value)).toBeNull();
    },
  );

  it.each(['0.0.0.0', '100.64.0.10', '192.168.1.20'])('предупреждает для %s', (value) => {
    expect(bindHostWarning(value)).toContain(`ELSYNC_BIND_HOST=${value}`);
  });
});
