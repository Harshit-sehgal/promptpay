// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/api/client';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ForgotPasswordPage from './forgot-password/page';
import LoginPage from './login/page';
import ResetPasswordPage from './reset-password/page';
import SignupPage from './signup/page';

const { push, login, signup, googleLogin } = vi.hoisted(() => ({
  push: vi.fn(),
  login: vi.fn(),
  signup: vi.fn(),
  googleLogin: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams('token=reset-token'),
}));

vi.mock('@/lib/api/client', () => ({
  default: {
    get: vi.fn(),
  },
}));

vi.mock('@/lib/api/services', () => ({
  authApi: {
    forgotPassword: vi.fn(),
    resetPassword: vi.fn(),
  },
}));

vi.mock('@ateva/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ login, signup, googleLogin }),
}));

describe('auth form label associations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/auth/login');
    vi.mocked(api.get).mockResolvedValue({
      data: { terms_of_service: '2026-07-16' },
    } as never);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('associates every login field, including the Two-factor code (if enabled)', async () => {
    render(<LoginPage />);

    expect(screen.getByLabelText('Email').id).toBe('login-email');
    expect(screen.getByLabelText('Password').id).toBe('login-password');
    expect(screen.getByLabelText('Two-factor code (if enabled)').id).toBe('login-two-factor');
    await waitFor(() => expect(fetch).toHaveBeenCalled());
  });

  it('names the signup link by the signup mode the server reports', async () => {
    render(<LoginPage />);
    expect(screen.getByRole('link', { name: 'Join the waitlist' })).toBeTruthy();
    cleanup();

    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ signupMode: 'open' }),
    } as never);
    render(<LoginPage />);
    expect(await screen.findByRole('link', { name: 'Create an account' })).toBeTruthy();
  });

  it('renders a durable confirmation after account erasure', async () => {
    window.history.replaceState(null, '', '/auth/login?deleted=1');
    render(<LoginPage />);

    expect((await screen.findByRole('status')).textContent).toContain(
      'Your account identity was permanently erased. You have been signed out.',
    );
  });

  it('preserves a canonical backup code when signing in with email and password', async () => {
    login.mockResolvedValue({ role: 'developer' });
    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'dev@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct-horse-battery-staple' },
    });
    fireEvent.change(screen.getByLabelText('Two-factor code (if enabled)'), {
      target: { value: 'abcd-efgh-jkmn' },
    });
    fireEvent.submit(screen.getByRole('form', { name: 'Sign in form' }));

    await waitFor(() =>
      expect(login).toHaveBeenCalledWith(
        'dev@example.com',
        'correct-horse-battery-staple',
        'ABCD-EFGH-JKMN',
      ),
    );
  });

  it('asks for the 2FA code in plain words and focuses its field on a challenge', async () => {
    login.mockRejectedValue({
      response: { status: 401, data: { message: 'x', twoFactorRequired: true } },
    });
    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dev@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw-pw-pw-pw' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Sign in form' }));

    expect(await screen.findByText(/6-digit code from your authenticator app/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Two-factor code (if enabled)'));
  });

  it('associates signup fields for both account types', async () => {
    render(<SignupPage />);
    // Signups are waitlist-only by default; the invite path reveals the form.
    fireEvent.click(await screen.findByRole('button', { name: /create your account/i }));

    expect(screen.getByLabelText('Email').id).toBe('signup-email');
    expect(screen.getByLabelText('Password').id).toBe('signup-password');
    expect(screen.getByLabelText(/Referral code/).id).toBe('signup-referral-code');
    expect(screen.getByLabelText(/I confirm that I am at least 18/).id).toBe(
      'signup-age-confirmation',
    );

    const developerRole = screen.getByRole('radio', { name: 'Developer' }) as HTMLInputElement;
    const advertiserRole = screen.getByRole('radio', { name: 'Advertiser' }) as HTMLInputElement;
    expect(developerRole.checked).toBe(true);
    fireEvent.click(advertiserRole);
    expect(advertiserRole.checked).toBe(true);
    expect(screen.getByLabelText('Company name').id).toBe('signup-company-name');
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/consent/required-versions'));
  });

  it('associates the forgot-password email field', () => {
    render(<ForgotPasswordPage />);

    expect(screen.getByLabelText('Email').id).toBe('forgot-password-email');
  });

  it('associates both reset-password fields', () => {
    render(<ResetPasswordPage />);

    expect(screen.getByLabelText('New password').id).toBe('reset-password-new');
    expect(screen.getByLabelText('Confirm new password').id).toBe('reset-password-confirm');
  });
});
