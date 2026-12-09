// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_MFA_RELOGIN_REQUIRED_KEY } from '@/lib/admin-mfa';
import api from '@/lib/api/client';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AuthProvider, useAuth } from './auth-context';

vi.mock('@/lib/api/client', () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

function Harness() {
  const { login, googleLogin } = useAuth();
  return (
    <>
      <button
        type="button"
        onClick={() => void login('admin@example.com', 'password', 'ABCD-EFGH-JKMN')}
      >
        Password login
      </button>
      <button
        type="button"
        onClick={() => void googleLogin('google-id-token', undefined, '234567')}
      >
        Google login
      </button>
      <button
        type="button"
        onClick={() => void googleLogin('google-id-token', undefined, 'PQRS-TUVW-XYZ2')}
      >
        Google backup login
      </button>
    </>
  );
}

describe('AuthProvider two-factor proof mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.get).mockRejectedValue(new Error('signed out'));
    vi.mocked(api.post).mockResolvedValue({
      data: {
        user: {
          id: 'admin-1',
          email: 'admin@example.com',
          role: 'super_admin',
          status: 'active',
          twoFactorEnabled: true,
        },
      },
    } as never);
  });

  afterEach(() => cleanup());

  it('sends a canonical backup code on password login and clears the admin re-login blocker', async () => {
    localStorage.setItem(ADMIN_MFA_RELOGIN_REQUIRED_KEY, '1');
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Password login' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/auth/login', {
        email: 'admin@example.com',
        password: 'password',
        twoFactorBackupCode: 'ABCD-EFGH-JKMN',
      }),
    );
    expect(localStorage.getItem(ADMIN_MFA_RELOGIN_REQUIRED_KEY)).toBeNull();
  });

  it('still signs in when the browser refuses local storage', async () => {
    const blocked = () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    const onResult = vi.fn();
    function LoginProbe() {
      const { login, user } = useAuth();
      return (
        <>
          <button
            type="button"
            onClick={() =>
              login('admin@example.com', 'password').then(
                () => onResult('ok'),
                (err: Error) => onResult(err.message),
              )
            }
          >
            Sign in
          </button>
          <span>{user ? 'signed in' : 'signed out'}</span>
        </>
      );
    }
    try {
      render(
        <AuthProvider>
          <LoginProbe />
        </AuthProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(onResult).toHaveBeenCalled());
      expect(onResult).toHaveBeenCalledWith('ok');
      expect(screen.getByText('signed in')).toBeTruthy();
    } finally {
      setItem.mockRestore();
      removeItem.mockRestore();
    }
  });

  it('sends a six-digit TOTP on Google login', async () => {
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Google login' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/auth/google', {
        idToken: 'google-id-token',
        role: undefined,
        twoFactorToken: '234567',
      }),
    );
  });

  it('sends a canonical backup code on Google login', async () => {
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Google backup login' }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/auth/google', {
        idToken: 'google-id-token',
        role: undefined,
        twoFactorBackupCode: 'PQRS-TUVW-XYZ2',
      }),
    );
  });
});

function SignupHarness({ onResult }: { onResult: (r: unknown) => void }) {
  const { signup } = useAuth();
  return (
    <button
      type="button"
      onClick={() =>
        signup({ email: 'friend@example.com', password: 'password123', role: 'developer' }).then(
          (u) => onResult({ ok: u }),
          (e) => onResult({ err: e }),
        )
      }
    >
      Sign up
    </button>
  );
}

describe('AuthProvider signup while invites are proven by email', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.get).mockRejectedValue(new Error('signed out'));
  });
  afterEach(() => cleanup());

  it('turns a mailed invite link into InviteEmailSentError and signs nobody in', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: { inviteEmailSent: true, code: 'INVITE_EMAIL_SENT', message: 'Check your inbox.' },
    } as never);
    const onResult = vi.fn();
    render(
      <AuthProvider>
        <SignupHarness onResult={onResult} />
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign up' }));
    await waitFor(() => expect(onResult).toHaveBeenCalled());
    const { err } = onResult.mock.calls[0][0] as { err: { name: string; message: string } };
    expect(err.name).toBe('InviteEmailSentError');
    expect(err.message).toBe('Check your inbox.');
    expect(localStorage.getItem('lastDashboard')).toBeNull();
  });

  it('refuses a success response that carries no account', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} } as never);
    const onResult = vi.fn();
    render(
      <AuthProvider>
        <SignupHarness onResult={onResult} />
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign up' }));
    await waitFor(() => expect(onResult).toHaveBeenCalled());
    const { err } = onResult.mock.calls[0][0] as { err: Error };
    expect(err.message).toMatch(/no account/);
  });
});
