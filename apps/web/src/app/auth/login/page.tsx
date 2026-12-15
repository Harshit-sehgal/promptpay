'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/api/errors';
import { authApi } from '@/lib/api/services';
import { useAuth } from '@/lib/auth-context';
import { resolvePostLoginPath } from '@/lib/auth-routing';
import { isValidTwoFactorInput, normalizeTwoFactorInput } from '@/lib/two-factor-input';

interface GoogleCredentialResponse {
  credential: string;
}

interface AuthenticatedUser {
  role: string;
}

/**
 * Thick SVGs for the Google "G" mark — rendered inline to avoid fetch.
 * Sizes: 20px (button), 38px (splash card).
 */
function GoogleG({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  );
}

/**
 * Read the `email` claim out of a Google ID token for display only.
 *
 * The token is NOT verified here and must never be trusted for anything but
 * prefilling the form — the API verifies it properly. Worst case the visitor
 * sees the wrong address prefilled and edits it.
 */
function emailFromIdToken(credential: string): string | null {
  try {
    const payload = credential.split('.')[1];
    if (!payload) return null;
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const claim = (JSON.parse(json) as { email?: unknown }).email;
    return typeof claim === 'string' ? claim : null;
  } catch {
    return null;
  }
}

/**
 * The API refuses to link Google to a pre-existing password account by email
 * alone, because an attacker who controls a Google Workspace domain could
 * otherwise mint a token for a victim's address and take the account over.
 * That refusal is correct, but on its own it strands the visitor on the sign-in
 * page holding a message about settings they cannot reach yet.
 */
function isExistingAccountConflict(message: string): boolean {
  return /account with this email already exists/i.test(message);
}

function settingsPathForRole(role: string | null | undefined): string | null {
  if (role === 'advertiser') return '/advertiser/settings';
  if (role === 'developer') return '/developer/settings';
  return null;
}

/** Keep transport errors out of browser-console output, especially request bodies. */
function safeErrorDetails(error: unknown) {
  const candidate = (error ?? {}) as {
    response?: { status?: unknown };
    code?: unknown;
    message?: unknown;
  };
  return {
    status: typeof candidate.response?.status === 'number' ? candidate.response.status : undefined,
    code: typeof candidate.code === 'string' ? candidate.code : undefined,
    message: typeof candidate.message === 'string' ? candidate.message : 'Unknown error',
  };
}

/** Convert the Google credential response into an idToken and call our API. */
async function handleGoogleCredential(
  credential: string,
  googleLoginFn: (idToken: string) => Promise<AuthenticatedUser>,
): Promise<{ error: string | null; user?: AuthenticatedUser }> {
  try {
    // credential from GIS is the ID token itself
    const user = await googleLoginFn(credential);
    return { error: null, user };
  } catch (err: unknown) {
    return { error: getErrorMessage(err, 'Google sign-in failed') };
  }
}

/** The API's answer to a right password on a 2FA account with no code yet. */
function isTwoFactorChallenge(err: unknown): boolean {
  const data = (err as { response?: { status?: number; data?: { twoFactorRequired?: unknown } } })
    ?.response;
  return data?.status === 401 && data.data?.twoFactorRequired === true;
}

export default function LoginPage() {
  const router = useRouter();
  const { login, googleLogin, refreshUser, user, isLoading, isAuthenticated } = useAuth();
  const [email, setEmail] = useState('');
  // Held from a refused Google sign-in so the password submit below can
  // complete the link in the same flow instead of sending the visitor away.
  const [pendingGoogleCredential, setPendingGoogleCredential] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [twoFactorInput, setTwoFactorInput] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  // Signups are invite-only unless the server says otherwise (fail closed).
  const [signupOpen, setSignupOpen] = useState(false);
  const [googleLinkFailure, setGoogleLinkFailure] = useState<{
    message: string;
    settingsPath: string | null;
  } | null>(null);
  const [accountDeleted, setAccountDeleted] = useState(false);
  const googleInitialized = useRef(false);
  const twoFactorInputRef = useRef('');

  const postLoginPath = (role: string | null | undefined) => {
    const returnTo = new URLSearchParams(window.location.search).get('returnTo');
    return resolvePostLoginPath(role, returnTo);
  };

  useEffect(() => {
    twoFactorInputRef.current = twoFactorInput;
  }, [twoFactorInput]);

  useEffect(() => {
    if (!isLoading && isAuthenticated && user && !pendingGoogleCredential && !googleLinkFailure) {
      const returnTo = new URLSearchParams(window.location.search).get('returnTo');
      (router.replace ?? router.push)(resolvePostLoginPath(user.role, returnTo));
    }
  }, [isLoading, isAuthenticated, user, pendingGoogleCredential, googleLinkFailure, router]);

  useEffect(() => {
    setAccountDeleted(new URLSearchParams(window.location.search).get('deleted') === '1');
  }, []);

  const handleMockGoogleLogin = async () => {
    setError('');
    if (twoFactorInput && !isValidTwoFactorInput(twoFactorInput)) {
      setError('Enter a 6-digit authenticator code or a backup code in XXXX-XXXX-XXXX format.');
      return;
    }
    setLoading(true);
    try {
      const user = await googleLogin('mock-google-token-developer', undefined, twoFactorInput);
      router.push(postLoginPath(user.role));
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Mock Google login failed'));
    } finally {
      setLoading(false);
    }
  };

  // Fetch Auth Config (Google Client ID) at runtime. Routed through the
  // same-origin `/api/auth/config` Route Handler so the fetch stays inside
  // CSP `connect-src 'self'` — a direct cross-origin fetch to the API origin
  // would be blocked by CSP in production.
  useEffect(() => {
    const fetchConfig = async () => {
      try {
        const res = await fetch('/api/auth/config');
        if (res.ok) {
          const data = await res.json();
          if (data?.signupMode === 'open') setSignupOpen(true);
          if (data.googleClientId) {
            setGoogleClientId(data.googleClientId);
            setGoogleEnabled(true);
          }
        }
      } catch (err: unknown) {
        // Silently degrade — Google sign-in button will show as disabled.
        console.error(
          'Auth config fetch failed (login):',
          err instanceof Error ? err.message : String(err),
        );
      }
    };
    fetchConfig();
  }, []);

  // Initialize Google Identity Services when Client ID is resolved
  useEffect(() => {
    if (!googleClientId || googleInitialized.current) return;

    // Load the GIS script
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.id) {
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: async (response: GoogleCredentialResponse) => {
            setError('');
            setGoogleLinkFailure(null);
            if (twoFactorInputRef.current && !isValidTwoFactorInput(twoFactorInputRef.current)) {
              setError(
                'Enter a 6-digit authenticator code or a backup code in XXXX-XXXX-XXXX format.',
              );
              return;
            }
            setLoading(true);
            const errorMsg = await handleGoogleCredential(response.credential, (idToken) =>
              googleLogin(idToken, undefined, twoFactorInputRef.current),
            );
            setLoading(false);
            if (errorMsg.error) {
              if (isExistingAccountConflict(errorMsg.error)) {
                // Turn the refusal into a route the visitor can actually walk:
                // prefill the address Google gave us and say what to do next.
                const googleEmail = emailFromIdToken(response.credential);
                if (googleEmail) setEmail(googleEmail);
                setPendingGoogleCredential(response.credential);
                setError(
                  'You already have a password account for this email. Enter your password below to link Google. After that, one tap signs you in.',
                );
              } else {
                setError(errorMsg.error);
              }
            } else {
              router.push(postLoginPath(errorMsg.user?.role));
            }
          },
          auto_select: false,
        });
        googleInitialized.current = true;

        // Render button on the element with id="google-signin-btn"
        const btn = document.getElementById('google-signin-btn');
        if (btn) {
          window.google.accounts.id.renderButton(btn, {
            type: 'standard',
            theme: 'outline',
            size: 'large',
            text: 'continue_with',
            shape: 'pill',
            // Google caps the rendered width at 400px; fill the form column up to that.
            width: Math.min(400, btn.clientWidth || 320),
            logo_alignment: 'center',
          });
        }
      }
    };
    document.body.appendChild(script);

    return () => {
      // Cleanup on unmount
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
    };
  }, [googleClientId, googleLogin, router]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setGoogleLinkFailure(null);
    setLoading(true);

    try {
      if (twoFactorInput && !isValidTwoFactorInput(twoFactorInput)) {
        setError('Enter a 6-digit authenticator code or a backup code in XXXX-XXXX-XXXX format.');
        return;
      }
      const user = await login(email, password, twoFactorInput);
      if (pendingGoogleCredential) {
        // Both accounts are now proven: the password account by this sign-in,
        // and the Google identity by the token the API re-verifies. This is the
        // "suggested linking" shape — never a silent match on email, which
        // OpenID Connect does not guarantee to be stable or unreassigned.
        const googleCredential = pendingGoogleCredential;
        setPendingGoogleCredential(null);
        try {
          await authApi.linkGoogle(googleCredential, password);
        } catch (linkErr: unknown) {
          // Never log the Axios error object: it carries config.data, including
          // both the current password and the Google ID token.
          console.warn('Google link after sign-in failed', safeErrorDetails(linkErr));
          setGoogleLinkFailure({
            message: `Your password sign-in succeeded, but Google could not be linked. ${getErrorMessage(linkErr, 'Please try again from account settings.')}`,
            settingsPath: settingsPathForRole(user.role),
          });
          return;
        }
        try {
          // `/auth/me` is the authoritative profile and includes googleVerified.
          // Refresh it before navigation so Settings does not render stale state.
          await refreshUser();
        } catch (refreshErr: unknown) {
          console.warn('Google link profile refresh failed', safeErrorDetails(refreshErr));
          setGoogleLinkFailure({
            message:
              'Google was linked, but we could not refresh your account status. Open account settings to confirm.',
            settingsPath: settingsPathForRole(user.role),
          });
          return;
        }
      }
      router.push(postLoginPath(user.role));
    } catch (err: unknown) {
      // The password was right and the account has 2FA: say what is needed in
      // plain words and put the cursor where the code goes, so Enter resubmits.
      if (isTwoFactorChallenge(err)) {
        setError('Enter the 6-digit code from your authenticator app, or a backup code.');
        document.getElementById('login-two-factor')?.focus();
        return;
      }
      setError(
        getErrorMessage(err, 'Sign-in failed. Check your email and password and try again.'),
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      <div className="w-full max-w-md">
        <div className="auth-form-frame">
          <h1 className="font-serif text-[26px] font-normal text-surface-950 mb-8">
            Sign in to Ateva
          </h1>
          <p className="auth-mobile-note mb-6 text-xs leading-5 text-surface-500">
            Private beta. Rewards are off.
          </p>

          {accountDeleted && (
            <div
              role="status"
              className="mb-5 rounded-xl border border-surface-200 bg-surface-100 p-3.5"
            >
              <p className="text-sm font-medium text-surface-800">
                Your account identity was permanently erased. You have been signed out.
              </p>
            </div>
          )}

          {error && (
            <div
              className="bg-red-50 border border-red-200/60 rounded-xl p-3.5 mb-5"
              role="alert"
              aria-live="polite"
            >
              <p className="text-red-700 text-sm">{error}</p>
            </div>
          )}

          {googleLinkFailure && (
            <div
              className="mb-5 rounded-xl border border-amber-200/70 bg-amber-50 p-3.5"
              role="alert"
              aria-live="polite"
            >
              <p className="text-sm text-amber-800">{googleLinkFailure.message}</p>
              {googleLinkFailure.settingsPath && (
                <Link
                  href={googleLinkFailure.settingsPath}
                  className="mt-2 inline-block text-sm font-medium text-amber-900 underline underline-offset-2"
                >
                  Open account settings to retry
                </Link>
              )}
            </div>
          )}

          <form className="space-y-5" onSubmit={handleSubmit} role="form" aria-label="Sign in form">
            <div>
              <label
                htmlFor="login-email"
                className="text-surface-700 text-sm font-medium mb-1.5 block"
              >
                Email
              </label>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                autoComplete="email"
                inputMode="email"

                className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="login-password"
                  className="text-surface-700 text-sm font-medium block"
                >
                  Password
                </label>
                <Link
                  href="/auth/forgot-password"
                  className="text-brand-500 underline underline-offset-2 hover:text-brand-600 text-sm font-medium transition-colors"
                >
                  Forgot password?
                </Link>
              </div>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                autoComplete="current-password"

                className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
              />
            </div>
            <div>
              <label
                htmlFor="login-two-factor"
                className="text-surface-700 text-sm font-medium mb-1.5 block"
              >
                Two-factor code (if enabled)
              </label>
              <input
                id="login-two-factor"
                type="text"
                value={twoFactorInput}
                onChange={(e) => setTwoFactorInput(normalizeTwoFactorInput(e.target.value))}
                inputMode="text"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={14}

                className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
              />
            </div>
            <Button
              type="submit"
              variant="brand"
              size="lg"
              isLoading={loading}
              disabled={loading}
              className="w-full text-sm"
            >
              {loading ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>

          <div className="flex items-center gap-3 my-6">
            <div className="flex-1 h-px bg-surface-200" />
            <span className="text-surface-500 text-xs">or</span>
            <div className="flex-1 h-px bg-surface-200" />
          </div>

          {/* Google Sign-In */}
          {googleEnabled ? (
            <div
              id="google-signin-btn"
              className="flex justify-center w-full min-h-[44px]"
              data-auto_select="false"
            />
          ) : (
            <p className="text-center text-sm text-surface-500">
              Google sign-in is unavailable. Use your email and password.
            </p>
          )}

          {process.env.NODE_ENV === 'development' && (
            <button
              onClick={handleMockGoogleLogin}
              type="button"
              className="w-full flex items-center justify-center gap-3 bg-surface-50 hover:bg-surface-100/80 border border-surface-200 text-surface-700 font-semibold py-3 rounded-xl text-sm mt-3 transition-all"
            >
              <GoogleG size={18} />
              <span>Continue with Mock Google</span>
            </button>
          )}

          <p className="text-surface-500 text-sm text-center mt-7">
            Don't have an account?{' '}
            <Link
              href="/auth/signup"
              className="text-brand-500 underline underline-offset-2 hover:text-brand-600 font-medium transition-colors"
            >
              {signupOpen ? 'Create an account' : 'Join the waitlist'}
            </Link>
          </p>
        </div>
      </div>
    </AuthShell>
  );
}

// Google Identity Services types are declared in `@/types/google.d.ts`
