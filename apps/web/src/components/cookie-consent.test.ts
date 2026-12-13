// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/api/client';
import { COOKIE_CONSENT_STORAGE_KEY } from '@/lib/consent-preferences';
import { resetRequiredConsentVersionsCache } from '@/lib/consent-versions';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import CookieConsent from './cookie-consent';

vi.mock('@/lib/api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: false }),
}));

vi.mock('@ateva/ui', () => ({
  useToast: () => ({ success: vi.fn() }),
}));

describe('CookieConsent version handling', () => {
  beforeEach(() => {
    resetRequiredConsentVersionsCache();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.mocked(api.get).mockReset();
    vi.mocked(api.post).mockReset();
  });

  afterEach(() => {
    resetRequiredConsentVersionsCache();
    cleanup();
  });

  it('waits for the required version and re-prompts a stale anonymous choice', async () => {
    window.localStorage.setItem(
      COOKIE_CONSENT_STORAGE_KEY,
      JSON.stringify({ choice: 'accepted', at: '2026-07-01T00:00:00.000Z', version: 'v1' }),
    );

    let resolveVersion!: (value: { data: { marketing_cookies: string } }) => void;
    vi.mocked(api.get).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVersion = resolve;
      }) as never,
    );
    vi.mocked(api.post).mockResolvedValue({} as never);

    render(createElement(CookieConsent));

    expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull();
    resolveVersion({ data: { marketing_cookies: 'v2' } });

    expect(await screen.findByRole('dialog', { name: 'Cookie consent' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));

    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY) ?? '{}',
      ) as { choice?: string; version?: string };
      expect(stored).toMatchObject({ choice: 'accepted', version: 'v2' });
      expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull();
    });
    expect(api.post).toHaveBeenCalledWith(
      '/consent/anonymous',
      expect.objectContaining({
        purpose: 'marketing_cookies',
        policyVersion: 'v2',
        granted: true,
      }),
    );
    const postMock = vi.mocked(api.post);
    expect(postMock.mock.calls[0]?.[1]).not.toHaveProperty('version');
  });

  it('withdraws an earlier acceptance when declining while the version cannot be loaded', async () => {
    window.localStorage.setItem(
      COOKIE_CONSENT_STORAGE_KEY,
      JSON.stringify({ choice: 'accepted', at: '2026-10-01T00:00:00.000Z', version: '2026-07-01' }),
    );
    vi.mocked(api.get).mockRejectedValue(new Error('Unavailable'));

    render(createElement(CookieConsent));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with essential cookies' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull(),
    );
    const stored = JSON.parse(window.localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY) ?? '{}');
    expect(stored).toMatchObject({ choice: 'declined', version: '2026-07-01' });
  });

  it('lets a visitor decline for this session when the required version cannot be loaded', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('Unavailable'));

    render(createElement(CookieConsent));

    expect(
      await screen.findByText(
        'Analytics can’t be turned on right now, so only essential cookies are in use.',
        { exact: false },
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    // Accepting needs the policy version to record, so the only choice offered
    // is the one that enables nothing.
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    const decline = screen.getByRole('button', {
      name: 'Continue with essential cookies',
    }) as HTMLButtonElement;
    expect(decline.disabled).toBe(false);

    fireEvent.click(decline);

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull(),
    );
    expect(window.localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY)).toBeNull();
    expect(api.post).not.toHaveBeenCalled();

    // The next page in the same session does not re-open it while the version is still down.
    cleanup();
    render(createElement(CookieConsent));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull();
  });

  it('can be declined while the required version is still loading', async () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}) as never);

    render(createElement(CookieConsent));
    // The banner opens on the settings event even before the version arrives.
    window.dispatchEvent(new Event('wl:open-cookie-settings'));

    const decline = (await screen.findByRole('button', { name: 'Decline' })) as HTMLButtonElement;
    expect(decline.disabled).toBe(false);
    fireEvent.click(decline);

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull(),
    );
    expect(api.post).not.toHaveBeenCalled();
  });

  it('stays closed after a decline made while the version was loading', async () => {
    let resolveVersion!: (value: { data: { marketing_cookies: string } }) => void;
    vi.mocked(api.get).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVersion = resolve;
      }) as never,
    );

    render(createElement(CookieConsent));
    window.dispatchEvent(new Event('wl:open-cookie-settings'));
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull(),
    );

    resolveVersion({ data: { marketing_cookies: 'v2' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull();
  });

  it('retries the required-version request without a page reload', async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce({ data: { marketing_cookies: 'v2' } } as never);

    render(createElement(CookieConsent));

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledTimes(2);
      expect((screen.getByRole('button', { name: 'Accept' }) as HTMLButtonElement).disabled).toBe(
        false,
      );
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });
  });
});
