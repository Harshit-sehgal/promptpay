// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@ateva/ui', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { WaitlistSignup } from './waitlist-signup';

const fetchMock = vi.fn();

function fillAndSubmit(email: string, buttonName: RegExp) {
  fireEvent.change(screen.getByLabelText(/^(work )?email$/i), { target: { value: email } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
}

function sentBody() {
  return JSON.parse(fetchMock.mock.calls[0][1].body as string);
}

describe('WaitlistSignup', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('counts a started form once per tab, without the typed value', async () => {
    sessionStorage.clear();
    const sendBeacon = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon });
    render(<WaitlistSignup audience="developer" />);
    const input = screen.getByLabelText(/^email$/i);
    fireEvent.input(input, { target: { value: 'a' } });
    fireEvent.input(input, { target: { value: 'ab' } });

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon.mock.calls[0][0]).toBe('/api/marketing/waitlist/event');
    const blob = sendBeacon.mock.calls[0][1] as Blob;
    expect(blob.size).toBe(JSON.stringify({ step: 'start', audience: 'developer' }).length);
  });

  it('asks a developer only for email and consent, and tags the signup', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<WaitlistSignup audience="developer" />);

    expect(screen.queryByLabelText(/company/i)).toBeNull();
    expect(screen.queryByLabelText(/country/i)).toBeNull();

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    await screen.findByText(/when beta access opens/i);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/marketing/waitlist');
    expect(sentBody()).toEqual({ email: 'dev@example.com', consent: true, audience: 'developer' });
  });

  it('holds the submit until the Turnstile check passes when a site key is set', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'site-key');
    vi.resetModules();
    const { WaitlistSignup: Gated } = await import('./waitlist-signup');
    render(<Gated audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    await screen.findByText(/complete the check above/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      document.querySelector('script[src^="https://challenges.cloudflare.com/turnstile/"]'),
    ).not.toBeNull();
    vi.unstubAllEnvs();
  });

  it('keeps the draft and shows no success when a developer signup fails', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /join the developer waitlist/i })).toBeTruthy(),
    );
    expect(screen.queryByText(/when beta access opens/i)).toBeNull();
    expect((screen.getByLabelText(/^(work )?email$/i) as HTMLInputElement).value).toBe(
      'dev@example.com',
    );
  });

  it('shows the failure inline as an alert, and clears it on the next try', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not add you/i);

    fireEvent.click(screen.getByRole('button', { name: /join the developer waitlist/i }));
    await screen.findByText(/when beta access opens/i);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('moves keyboard focus to the success message', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    const status = await screen.findByRole('status');
    await waitFor(() => expect(document.activeElement).toBe(status));
  });

  it('lets a mistyped email be changed in place, keeping the draft', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@exmaple.com', /join the developer waitlist/i);
    await screen.findByText('dev@exmaple.com');
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));

    expect((screen.getByLabelText(/^email$/i) as HTMLInputElement).value).toBe('dev@exmaple.com');
  });

  it('sends the country code upper-cased', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<WaitlistSignup />);

    fireEvent.change(screen.getByLabelText(/country/i), { target: { value: 'gb' } });
    fillAndSubmit('ads@example.com', /join the sponsor waitlist/i);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBody().country).toBe('GB');
  });

  it('sends a filled honeypot so the server can refuse the bot', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const { container } = render(<WaitlistSignup audience="developer" />);

    fireEvent.change(container.querySelector('input[name="website"]')!, {
      target: { value: 'https://spam.example' },
    });
    fillAndSubmit('bot@example.com', /join the developer waitlist/i);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBody().website).toBe('https://spam.example');
  });

  it('defaults to the sponsor form and always says which list it joins', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<WaitlistSignup />);

    expect(screen.getByLabelText(/company/i)).toBeTruthy();
    fillAndSubmit('ads@example.com', /join the sponsor waitlist/i);

    await screen.findByText(/on the sponsor waitlist/i);
    expect(sentBody().audience).toBe('advertiser');
    expect(sentBody()).not.toHaveProperty('website');
  });

  it('switches between the developer and sponsor lists, keeping the email', () => {
    render(<WaitlistSignup audience="developer" />);
    const email = screen.getByLabelText(/^email$/i) as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'both@example.com' } });
    fireEvent.click(screen.getByRole('checkbox'));

    fireEvent.click(screen.getByRole('radio', { name: /sponsor/i }));

    expect(screen.getByLabelText(/company/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /join the sponsor waitlist/i })).toBeTruthy();
    expect((screen.getByLabelText(/^work email$/i) as HTMLInputElement).value).toBe(
      'both@example.com',
    );
    // The consent text changed, so the earlier tick no longer covers it.
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: /developer/i }));
    expect(screen.queryByLabelText(/company/i)).toBeNull();
  });

  it('opens on the list a shared link names', () => {
    const prevUrl = window.location.href;
    window.history.replaceState(null, '', '/?waitlist=sponsor');
    try {
      render(<WaitlistSignup audience="developer" />);
      expect((screen.getByRole('radio', { name: /sponsor/i }) as HTMLInputElement).checked).toBe(
        true,
      );
    } finally {
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('passes a valid share-link code and drops a mangled one', async () => {
    const prevUrl = window.location.href;
    fetchMock.mockResolvedValue({ ok: true });
    try {
      window.history.replaceState(null, '', '/?ref=friendCode01');
      render(<WaitlistSignup audience="developer" />);
      fillAndSubmit('dev@example.com', /join the developer waitlist/i);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(sentBody().ref).toBe('friendCode01');

      cleanup();
      fetchMock.mockClear();
      window.history.replaceState(null, '', '/?ref=<script>');
      render(<WaitlistSignup audience="developer" />);
      fillAndSubmit('dev@example.com', /join the developer waitlist/i);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(sentBody().ref).toBeUndefined();
    } finally {
      sessionStorage.clear();
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('keeps the share code after an in-page link drops the query string', async () => {
    const prevUrl = window.location.href;
    fetchMock.mockResolvedValue({ ok: true });
    try {
      window.history.replaceState(null, '', '/?ref=friendCode01&utm_source=x');
      render(<WaitlistSignup audience="developer" />);
      window.history.replaceState(null, '', '/#waitlist');
      fillAndSubmit('dev@example.com', /join the developer waitlist/i);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(sentBody()).toMatchObject({ ref: 'friendCode01', utmSource: 'x' });
    } finally {
      sessionStorage.clear();
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('shows the person their own share link after joining', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ received: true, referralCode: 'myOwnCode123' }),
    });
    render(<WaitlistSignup audience="developer" />);
    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    expect(await screen.findByText(`${window.location.origin}/?ref=myOwnCode123`)).toBeTruthy();
    expect(screen.getByRole('button', { name: /copy link/i })).toBeTruthy();
  });

  it('tells a returning person they were already on the list', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ received: true, alreadySignedUp: true }),
    });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    await screen.findByText(/already on the developer waitlist/i);
  });

  it('offers the other list after joining one, with the email kept', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);
    fireEvent.click(await screen.findByRole('button', { name: /join the sponsor waitlist too/i }));

    expect(screen.getByRole('button', { name: /join the sponsor waitlist/i })).toBeTruthy();
    expect((screen.getByLabelText(/^work email$/i) as HTMLInputElement).value).toBe(
      'dev@example.com',
    );
  });

  it('says to wait when the API is rate limiting', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 });
    render(<WaitlistSignup audience="developer" />);

    fillAndSubmit('dev@example.com', /join the developer waitlist/i);

    expect((await screen.findByRole('alert')).textContent).toMatch(/too many tries/i);
  });

  it('captures UTM params and strips query/hash from external document.referrer', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    const prevUrl = window.location.href;
    const prevReferrer = Object.getOwnPropertyDescriptor(document, 'referrer');
    window.history.replaceState(
      null,
      '',
      '/?utm_source=hn&utm_medium=social&utm_campaign=waitlist-launch',
    );
    Object.defineProperty(document, 'referrer', {
      configurable: true,
      value: 'https://news.ycombinator.com/item?id=12345#comments',
    });
    try {
      render(<WaitlistSignup audience="developer" />);
      fillAndSubmit('utm@example.com', /join the developer waitlist/i);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(sentBody()).toEqual({
        email: 'utm@example.com',
        consent: true,
        audience: 'developer',
        utmSource: 'hn',
        utmMedium: 'social',
        utmCampaign: 'waitlist-launch',
        referrer: 'https://news.ycombinator.com/item',
      });
    } finally {
      window.history.replaceState(null, '', prevUrl);
      if (prevReferrer) Object.defineProperty(document, 'referrer', prevReferrer);
    }
  });
});
