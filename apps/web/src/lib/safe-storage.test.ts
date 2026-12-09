// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readLocal, removeLocal, writeLocal } from './safe-storage';

describe('safe-storage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('reads, writes and removes when storage works', () => {
    writeLocal('k', 'v');
    expect(readLocal('k')).toBe('v');
    removeLocal('k');
    expect(readLocal('k')).toBeNull();
  });

  it('never throws when the browser blocks or fills storage', () => {
    const blocked = () => {
      throw new DOMException('Storage is disabled', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);

    expect(readLocal('k')).toBeNull();
    expect(() => writeLocal('k', 'v')).not.toThrow();
    expect(() => removeLocal('k')).not.toThrow();
  });
});
