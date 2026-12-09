import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  signup: vi.fn(),
  getRequiredConsentVersions: vi.fn(),
  getSignupMode: vi.fn(),
  getCredentials: vi.fn(),
  setCredentials: vi.fn(),
  prompt: vi.fn(),
}));

vi.mock('../lib/api-client', () => ({
  // `function` (not arrow) so `new ApiClient()` works under vitest.
  ApiClient: vi.fn(function () {
    return {
      login: mocks.login,
      signup: mocks.signup,
      getRequiredConsentVersions: mocks.getRequiredConsentVersions,
      getSignupMode: mocks.getSignupMode,
    };
  }),
  waitlistUrl: () => 'https://ateva.test/#waitlist',
}));

vi.mock('../lib/credentials', () => ({
  getCredentials: mocks.getCredentials,
  setCredentials: mocks.setCredentials,
}));

vi.mock('../lib/prompt', () => ({
  prompt: mocks.prompt,
}));

import { runAuth } from './auth';

const loginResult = {
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  user: { id: 'user_123', role: 'developer' },
};

describe('runAuth login', () => {
  let exitSpy: { mockRestore: () => void };
  let logSpy: { mockRestore: () => void };
  let errorSpy: { mockRestore: () => void };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCredentials.mockReturnValue(null);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`process.exit:${code ?? ''}`);
      });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('logs in with email and password only when 2FA is not required', async () => {
    mocks.prompt.mockResolvedValueOnce('password-1');
    mocks.login.mockResolvedValueOnce(loginResult);

    await runAuth({ email: 'dev@example.com' });

    expect(mocks.prompt).toHaveBeenCalledWith('Password:', { silent: true });
    expect(mocks.login).toHaveBeenCalledWith({
      email: 'dev@example.com',
      password: 'password-1',
    });
    expect(mocks.setCredentials).toHaveBeenCalledWith({
      email: 'dev@example.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user_123',
      role: 'developer',
    });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('prompts for a 2FA code and retries login when the API returns a 2FA challenge', async () => {
    mocks.prompt.mockResolvedValueOnce('password-1').mockResolvedValueOnce('123456');
    mocks.login
      .mockRejectedValueOnce({
        status: 401,
        message: 'Two-factor authentication code required',
        twoFactorRequired: true,
      })
      .mockResolvedValueOnce(loginResult);

    await runAuth({ email: 'dev@example.com' });

    expect(mocks.prompt).toHaveBeenNthCalledWith(1, 'Password:', { silent: true });
    expect(mocks.prompt).toHaveBeenNthCalledWith(2, 'Two-factor code:', { silent: true });
    expect(mocks.login).toHaveBeenNthCalledWith(1, {
      email: 'dev@example.com',
      password: 'password-1',
    });
    expect(mocks.login).toHaveBeenNthCalledWith(2, {
      email: 'dev@example.com',
      password: 'password-1',
      twoFactorToken: '123456',
    });
    expect(mocks.setCredentials).toHaveBeenCalledWith({
      email: 'dev@example.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user_123',
      role: 'developer',
    });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('does not persist credentials when the 2FA challenge is cancelled', async () => {
    mocks.prompt.mockResolvedValueOnce('password-1').mockResolvedValueOnce('');
    mocks.login.mockRejectedValueOnce({
      status: 401,
      message: 'Two-factor authentication code required',
      twoFactorRequired: true,
    });

    await expect(runAuth({ email: 'dev@example.com' })).rejects.toThrow('process.exit:1');

    expect(mocks.login).toHaveBeenCalledTimes(1);
    expect(mocks.setCredentials).not.toHaveBeenCalled();
  });
});

describe('runAuth signup consent versions', () => {
  let exitSpy: { mockRestore: () => void };
  let logSpy: { mockRestore: () => void };
  let errorSpy: { mockRestore: () => void };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCredentials.mockReturnValue(null);
    mocks.getSignupMode.mockResolvedValue('open');
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`process.exit:${code ?? ''}`);
      });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('does not create an account when current consent versions cannot be loaded', async () => {
    mocks.prompt
      .mockResolvedValueOnce('CLI User')
      .mockResolvedValueOnce('password-1')
      .mockResolvedValueOnce('password-1')
      .mockResolvedValueOnce('1')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('y')
      .mockResolvedValueOnce('y');
    mocks.getRequiredConsentVersions.mockRejectedValueOnce(new Error('network down'));

    await expect(runAuth({ email: 'dev@example.com', signup: true })).rejects.toThrow(
      'process.exit:1',
    );

    expect(mocks.signup).not.toHaveBeenCalled();
    expect(mocks.setCredentials).not.toHaveBeenCalled();
  });

  it('does not create an account when age or terms consent is declined', async () => {
    mocks.prompt
      .mockResolvedValueOnce('CLI User')
      .mockResolvedValueOnce('password-1')
      .mockResolvedValueOnce('password-1')
      .mockResolvedValueOnce('1')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('n') // age declined
      .mockResolvedValueOnce('y');

    await expect(runAuth({ email: 'dev@example.com', signup: true })).rejects.toThrow(
      'process.exit:1',
    );

    // Declining consent must short-circuit before any version fetch or signup.
    expect(mocks.getRequiredConsentVersions).not.toHaveBeenCalled();
    expect(mocks.signup).not.toHaveBeenCalled();
    expect(mocks.setCredentials).not.toHaveBeenCalled();
  });

  it('forwards accepted consent and the live policy version to signup', async () => {
    mocks.prompt
      .mockResolvedValueOnce('CLI User')
      .mockResolvedValueOnce('password-1')
      .mockResolvedValueOnce('password-1')
      .mockResolvedValueOnce('1')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('y')
      .mockResolvedValueOnce('y');
    mocks.getRequiredConsentVersions.mockResolvedValueOnce({
      terms_of_service: '2026-07-09',
      privacy_policy: '2026-07-09',
    });
    mocks.signup.mockResolvedValueOnce({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      user: { id: 'user_123', role: 'developer', referralCode: null },
    });

    await runAuth({ email: 'dev@example.com', signup: true });

    expect(mocks.getRequiredConsentVersions).toHaveBeenCalledTimes(1);
    expect(mocks.signup).toHaveBeenCalledWith({
      email: 'dev@example.com',
      password: 'password-1',
      role: 'developer',
      name: 'CLI User',
      referrerCode: undefined,
      ageConfirmed: true,
      termsAccepted: true,
      policyVersion: '2026-07-09',
    });
    expect(mocks.setCredentials).toHaveBeenCalledWith({
      email: 'dev@example.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user_123',
      role: 'developer',
    });
  });
});

describe('runAuth signup while the beta is waitlist-only', () => {
  let exitSpy: { mockRestore: () => void };
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  const fullSignupAnswers = ['CLI User', 'password-1', 'password-1', '1', '', 'y', 'y'];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCredentials.mockReturnValue(null);
    mocks.getSignupMode.mockResolvedValue('waitlist');
    mocks.getRequiredConsentVersions.mockResolvedValue({ terms_of_service: '2026-07-09' });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`process.exit:${code ?? ''}`);
      });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  const printed = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');

  it('stops before asking for a password when the person has no invite', async () => {
    mocks.prompt.mockResolvedValueOnce('');

    await runAuth({ email: 'dev@example.com', signup: true });

    expect(mocks.prompt).toHaveBeenCalledTimes(1);
    expect(mocks.signup).not.toHaveBeenCalled();
    expect(mocks.setCredentials).not.toHaveBeenCalled();
    expect(printed(logSpy)).toContain('https://ateva.test/#waitlist');
    expect(printed(logSpy)).toMatch(/invite-only/);
  });

  it('lets an invited person continue to the normal signup', async () => {
    mocks.prompt.mockResolvedValueOnce('y');
    for (const answer of fullSignupAnswers) mocks.prompt.mockResolvedValueOnce(answer);
    mocks.signup.mockResolvedValueOnce({
      accessToken: 'a',
      refreshToken: 'r',
      user: { id: 'user_1', role: 'developer', referralCode: null },
    });

    await runAuth({ email: 'dev@example.com', signup: true });

    expect(mocks.signup).toHaveBeenCalledTimes(1);
    expect(mocks.setCredentials).toHaveBeenCalledTimes(1);
  });

  it('stores nothing and points to the inbox when the API mails an invite link', async () => {
    mocks.prompt.mockResolvedValueOnce('y');
    for (const answer of fullSignupAnswers) mocks.prompt.mockResolvedValueOnce(answer);
    mocks.signup.mockResolvedValueOnce({
      inviteEmailSent: true,
      code: 'INVITE_EMAIL_SENT',
      message: 'Check your inbox.',
    });

    await runAuth({ email: 'dev@example.com', signup: true });

    expect(mocks.setCredentials).not.toHaveBeenCalled();
    expect(printed(logSpy)).toContain('We emailed a link to dev@example.com');
    expect(printed(logSpy)).toContain('ateva auth --email dev@example.com');
    expect(printed(logSpy)).not.toMatch(/Account created/);
  });

  it('points to the waitlist when the API refuses an uninvited email', async () => {
    mocks.prompt.mockResolvedValueOnce('y');
    for (const answer of fullSignupAnswers) mocks.prompt.mockResolvedValueOnce(answer);
    mocks.signup.mockRejectedValueOnce({
      status: 403,
      code: 'SIGNUPS_CLOSED',
      message: 'Ateva is invite-only right now. Join the waitlist.',
    });

    await expect(runAuth({ email: 'dev@example.com', signup: true })).rejects.toThrow(
      'process.exit:1',
    );
    expect(mocks.setCredentials).not.toHaveBeenCalled();
    expect(printed(errorSpy)).toContain('invite-only');
    expect(printed(errorSpy)).toContain('https://ateva.test/#waitlist');
  });

  it('does not mention the waitlist for an unrelated signup failure', async () => {
    mocks.getSignupMode.mockResolvedValue('open');
    for (const answer of fullSignupAnswers) mocks.prompt.mockResolvedValueOnce(answer);
    mocks.signup.mockRejectedValueOnce({ status: 409, message: 'Email already registered' });

    await expect(runAuth({ email: 'dev@example.com', signup: true })).rejects.toThrow(
      'process.exit:1',
    );
    expect(printed(errorSpy)).not.toContain('#waitlist');
  });
});
