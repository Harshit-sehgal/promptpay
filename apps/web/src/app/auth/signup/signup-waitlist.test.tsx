// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/api/client';
import { InviteEmailSentError } from '@/lib/signup-invite';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import SignupPage from './page';

const { push, signup, googleLogin } = vi.hoisted(() => ({
  push: vi.fn(),
  signup: vi.fn(),
  googleLogin: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ signup, googleLogin }) }));
vi.mock('@ateva/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

function stubConfig(response: ((...args: never[]) => Promise<unknown>) | unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      typeof response === 'function'
        ? (response as (...args: never[]) => Promise<unknown>)
        : async () => ({ ok: true, json: async () => response }),
    ),
  );
}

const closedError = Object.assign(new Error('Request failed with status code 403'), {
  response: {
    status: 403,
    data: {
      code: 'SIGNUPS_CLOSED',
      message: 'Ateva is invite-only right now. Join the waitlist.',
    },
  },
});

async function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'friend@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
  fireEvent.click(screen.getByLabelText(/I confirm that I am at least 18/));
  // Wait for the policy version so submit reaches the API.
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
}

describe('signup page while the beta is waitlist-only', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/auth/signup');
    vi.mocked(api.get).mockResolvedValue({ data: { terms_of_service: '2026-07-16' } } as never);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the developer waitlist, not the account form, by default', async () => {
    stubConfig({ signupMode: 'waitlist' });
    render(<SignupPage />);
    expect(await screen.findByRole('heading', { name: /invite-only/i })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Developer waitlist signup' })).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('shows the advertiser waitlist for an advertiser signup link', async () => {
    window.history.replaceState(null, '', '/auth/signup?role=advertiser');
    stubConfig({ signupMode: 'waitlist' });
    render(<SignupPage />);
    expect(await screen.findByRole('form', { name: 'Advertiser waitlist signup' })).toBeTruthy();
  });

  it.each([
    ['an older API without signupMode', async () => ({ ok: true, json: async () => ({}) })],
    [
      'an unexpected mode value',
      async () => ({ ok: true, json: async () => ({ signupMode: 'OPEN' }) }),
    ],
    ['a failed config request', async () => ({ ok: false, json: async () => ({}) })],
    ['a network error', async () => Promise.reject(new Error('offline'))],
    [
      'a non-JSON body',
      async () => ({ ok: true, json: async () => Promise.reject(new SyntaxError('x')) }),
    ],
  ])('stays on the waitlist after %s', async (_label, response) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubConfig(response);
    render(<SignupPage />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(await screen.findByRole('heading', { name: /invite-only/i })).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('shows neither the waitlist nor the form until the config answers', async () => {
    let answer: (value: unknown) => void = () => undefined;
    stubConfig(() => new Promise((resolve) => (answer = resolve)));
    render(<SignupPage />);
    expect(screen.getByRole('status', { name: /loading/i })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /invite-only/i })).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
    answer({ ok: true, json: async () => ({ signupMode: 'open' }) });
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /invite-only/i })).toBeNull();
  });

  it('falls back to the waitlist when the config never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubConfig(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('timeout'))),
        ),
    );
    render(<SignupPage />);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await screen.findByRole('heading', { name: /invite-only/i })).toBeTruthy();
    vi.useRealTimers();
  });

  it('shows the account form when the API reports signups open', async () => {
    stubConfig({ signupMode: 'open' });
    render(<SignupPage />);
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(screen.getByText('Ateva is in private beta.')).toBeTruthy();
  });

  it('reveals the account form for an invited person', async () => {
    stubConfig({ signupMode: 'waitlist' });
    render(<SignupPage />);
    fireEvent.click(await screen.findByRole('button', { name: /create your account/i }));
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByText('Use the email address your invite was sent to.')).toBeTruthy();
    // The referral field must not read like the waitlist invite.
    expect(screen.queryByPlaceholderText(/invite/i)).toBeNull();
  });

  it('turns an API waitlist refusal into a way back to the waitlist', async () => {
    stubConfig({ signupMode: 'waitlist' });
    signup.mockRejectedValueOnce(closedError);
    render(<SignupPage />);
    fireEvent.click(await screen.findByRole('button', { name: /create your account/i }));
    await fillAndSubmit();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/invite-only/i);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /join the waitlist instead/i }));
    expect(screen.getByRole('form', { name: 'Developer waitlist signup' })).toBeTruthy();
  });

  it('does not offer the waitlist for an unrelated signup error', async () => {
    stubConfig({ signupMode: 'open' });
    signup.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        response: { status: 409, data: { message: 'Email already registered' } },
      }),
    );
    render(<SignupPage />);
    await screen.findByLabelText('Password');
    await fillAndSubmit();
    expect((await screen.findByRole('alert')).textContent).toMatch(/already registered/);
    expect(screen.queryByRole('button', { name: /join the waitlist instead/i })).toBeNull();
  });
});

/** An invite link token as the API mints it (the page only reads its email). */
function fakeInviteToken(email: string) {
  const b64 = (v: object) =>
    btoa(JSON.stringify(v)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'RS256' })}.${b64({ email, action: 'signup-invite' })}.sig`;
}

describe('signup page: invites are proven through the inbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/auth/signup');
    vi.mocked(api.get).mockResolvedValue({ data: { terms_of_service: '2026-07-16' } } as never);
    stubConfig({ signupMode: 'waitlist' });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('tells an invited signup to check its inbox instead of signing in', async () => {
    signup.mockRejectedValueOnce(new InviteEmailSentError('Check your inbox.'));
    render(<SignupPage />);
    fireEvent.click(await screen.findByRole('button', { name: /create your account/i }));
    await fillAndSubmit();

    expect(await screen.findByRole('heading', { name: /check your inbox/i })).toBeTruthy();
    expect(screen.getByText('friend@example.com')).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens the form from the emailed link, prefilled, and sends the token back', async () => {
    const token = fakeInviteToken('friend@example.com');
    window.history.replaceState(
      null,
      '',
      `/auth/signup?role=developer&invite=${encodeURIComponent(token)}`,
    );
    signup.mockResolvedValueOnce({ role: 'developer' });
    render(<SignupPage />);

    const emailInput = (await screen.findByLabelText('Email')) as HTMLInputElement;
    await waitFor(() => expect(emailInput.value).toBe('friend@example.com'));
    // The 24h credential leaves the address bar; other params stay.
    expect(window.location.search).toBe('?role=developer');
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByLabelText(/I confirm that I am at least 18/));
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() =>
      expect(signup).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'friend@example.com', inviteToken: token }),
      ),
    );
    await waitFor(() => expect(push).toHaveBeenCalled());
  });

  it('drops a rejected link so the next try mails a fresh one', async () => {
    const token = fakeInviteToken('friend@example.com');
    window.history.replaceState(null, '', `/auth/signup?invite=${encodeURIComponent(token)}`);
    signup.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 400'), {
        response: {
          status: 400,
          data: {
            code: 'INVITE_TOKEN_INVALID',
            message: 'This invite link is invalid or expired.',
          },
        },
      }),
    );
    signup.mockRejectedValueOnce(new InviteEmailSentError('Check your inbox.'));
    render(<SignupPage />);
    await screen.findByLabelText('Password');
    await fillAndSubmit();
    expect((await screen.findByRole('alert')).textContent).toMatch(/invalid or expired/);

    fireEvent.click(screen.getByRole('button', { name: /create account/i }));
    await waitFor(() => expect(signup).toHaveBeenCalledTimes(2));
    expect(signup.mock.calls[1][0]).not.toHaveProperty('inviteToken');
    expect(await screen.findByRole('heading', { name: /check your inbox/i })).toBeTruthy();
  });
});
