import { describe, expect, it } from 'vitest';

import { DEPLOYED_SAMPLE_RATE, LOCAL_SAMPLE_RATE, sentrySampleRate } from './sentry-sample-rate';

describe('sentrySampleRate', () => {
  it('samples everything locally and 10% in deployed environments by default', () => {
    expect(sentrySampleRate('development', undefined)).toBe(LOCAL_SAMPLE_RATE);
    expect(sentrySampleRate('test', undefined)).toBe(LOCAL_SAMPLE_RATE);
    expect(sentrySampleRate('staging', undefined)).toBe(DEPLOYED_SAMPLE_RATE);
    expect(sentrySampleRate('production', undefined)).toBe(DEPLOYED_SAMPLE_RATE);
  });

  it('uses a valid override, including the 0 and 1 bounds', () => {
    expect(sentrySampleRate('staging', '0.02')).toBe(0.02);
    expect(sentrySampleRate('production', '0')).toBe(0);
    expect(sentrySampleRate('production', '1')).toBe(1);
    expect(sentrySampleRate('development', ' 0.5 ')).toBe(0.5);
  });

  it('falls back to the default for empty, malformed or out-of-range values', () => {
    for (const raw of ['', '   ', 'abc', 'NaN', 'Infinity', '-0.1', '1.5', '10']) {
      expect(sentrySampleRate('staging', raw)).toBe(DEPLOYED_SAMPLE_RATE);
      expect(sentrySampleRate('development', raw)).toBe(LOCAL_SAMPLE_RATE);
    }
  });
});
