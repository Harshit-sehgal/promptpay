import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/api/client';

import { getRequiredConsentVersions, resetRequiredConsentVersionsCache } from './consent-versions';

vi.mock('@/lib/api/client', () => ({
  default: { get: vi.fn() },
}));

describe('getRequiredConsentVersions', () => {
  beforeEach(() => {
    resetRequiredConsentVersionsCache();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetRequiredConsentVersionsCache();
  });

  it('collapses concurrent callers into a single request', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: { terms_of_service: '2026-07-16', marketing_cookies: '2026-07-16' },
    } as never);

    const results = await Promise.all([
      getRequiredConsentVersions(),
      getRequiredConsentVersions(),
      getRequiredConsentVersions(),
    ]);

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith('/consent/required-versions');
    for (const r of results) {
      expect(r).toEqual({ terms_of_service: '2026-07-16', marketing_cookies: '2026-07-16' });
    }
  });

  it('recovers after a transient error and supports custom fetchers', async () => {
    const customFetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ marketing_cookies: 'v2' });

    await expect(getRequiredConsentVersions(customFetcher)).rejects.toThrow('offline');
    await expect(getRequiredConsentVersions(customFetcher)).resolves.toEqual({
      marketing_cookies: 'v2',
    });
    expect(customFetcher).toHaveBeenCalledTimes(2);
  });
});
