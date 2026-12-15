'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { AuthShell } from '@/components/auth-shell';
import { isSignupsClosedError, SignupWaitlistGate } from '@/components/signup-waitlist-gate';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth-context';
import { getDashboardPath, resolveSignupIntent, SignupRole } from '@/lib/auth-routing';
import { getRequiredConsentVersions } from '@/lib/consent-versions';
import {
  inviteTokenEmail,
  isInviteEmailSent,
  isInviteTokenInvalid,
  readInviteTokenFromLocation,
} from '@/lib/signup-invite';

interface GoogleCredentialResponse {
  credential: string;
}

interface AuthenticatedUser {
  role: string;
}

/** Convert the Google credential response into an idToken and call our API. */
async function handleGoogleCredential(
  credential: string,
  googleLoginFn: (
    idToken: string,
    role?: string,
    twoFactorToken?: string,
    consent?: {
      ageConfirmed?: boolean;
      termsAccepted?: boolean;
      policyVersion?: string;
      referrerCode?: string;
    },
  ) => Promise<AuthenticatedUser>,
  role: SignupRole,
  consent?: {
    ageConfirmed?: boolean;
    termsAccepted?: boolean;
    policyVersion?: string;
    referrerCode?: string;
  },
): Promise<{ error: string | null; closed: boolean; user?: AuthenticatedUser }> {
  try {
    // credential from GIS is the ID token itself
    const user = await googleLoginFn(credential, role, undefined, consent);
    return { error: null, closed: false, user };
  } catch (err: unknown) {
    return {
      error: getErrorMessage(err, 'Google sign-in failed'),
      closed: isSignupsClosedError(err),
    };
  }
}

// Lightweight client-side validation mirroring the server Zod contract so
// obviously-invalid input is blocked before any network request.
const signupSchema = z.object({
  email: z.email({ message: 'Please enter a valid email address.' }),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
  ageConfirmed: z
    .boolean()
    .refine((v) => v === true, 'You must confirm you are at least 18 years old to continue.'),
});

export default function SignupPage() {
  const router = useRouter();
  const { signup, googleLogin } = useAuth();
  const [role, setRole] = useState<SignupRole>('developer');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [referrerCode, setReferrerCode] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const googleInitialized = useRef(false);
  // Waitlist-only beta. Start closed and open only when the API says so, so a
  // slow, failed or tampered config fetch shows the waitlist rather than the
  // form. The API enforces the rule either way; this only routes people.
  const [signupMode, setSignupMode] = useState<'open' | 'waitlist'>('waitlist');
  // Until the config answers, show neither page: flashing the waitlist at
  // people who may get the open form confuses them and races automation.
  const [modeResolved, setModeResolved] = useState(false);
  const [inviteRevealed, setInviteRevealed] = useState(false);
  const [signupsClosed, setSignupsClosed] = useState(false);
  // The signed link from the invite email, and whether we just mailed one.
  const [inviteToken, setInviteToken] = useState('');
  const [inviteSentTo, setInviteSentTo] = useState('');
  const showForm = signupMode === 'open' || inviteRevealed;
  const roleRef = useRef(role);
  const ageConfirmedRef = useRef(ageConfirmed);

  // A-047: Fetch the current required consent versions from the server so the
  // recorded acceptance matches the active server policy, not a hardcoded
  // date that drifts after a backend bump.
  const [policyVersion, setPolicyVersion] = useState<string | null>(null);
  const policyRef = useRef(policyVersion);
  const referrerCodeRef = useRef(referrerCode);

  useEffect(() => {
    referrerCodeRef.current = referrerCode;
  }, [referrerCode]);

  useEffect(() => {
    const fetchVersions = async () => {
      try {
        const versions = await getRequiredConsentVersions();
        const version = versions?.terms_of_service || versions?.privacy_policy;
        if (!version) throw new Error('Required consent versions missing from server response');
        setPolicyVersion(version);
      } catch {
        setPolicyVersion(null);
        setError(
          'Could not load the current terms and privacy policy versions. Refresh and try again.',
        );
      }
    };
    fetchVersions();
  }, []);

  // Keep policyRef in sync so the GIS callback closure reads the latest version
  useEffect(() => {
    policyRef.current = policyVersion;
  }, [policyVersion]);

  useEffect(() => {
    const intent = resolveSignupIntent(window.location.search);
    setReferrerCode(intent.referrerCode);
    setRole(intent.role);
    // Arriving from the invite email: show the form for that address.
    const token = readInviteTokenFromLocation(window.location.search);
    if (token) {
      // The token creates the account for that inbox for 24h: keep it out of
      // browser history and error-tracker breadcrumbs once it is in memory.
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      setInviteToken(token);
      setInviteRevealed(true);
      const invitedEmail = inviteTokenEmail(token);
      if (invitedEmail) setEmail(invitedEmail);
    }
  }, []);

  // Keep roleRef in sync with role state
  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  // Keep ageConfirmedRef in sync so the Google callback closure sees the latest
  // checkbox state without re-initializing the GIS button.
  useEffect(() => {
    ageConfirmedRef.current = ageConfirmed;
  }, [ageConfirmed]);

  const handleMockGoogleSignup = async () => {
    setError('');
    if (!ageConfirmed) {
      setError('You must confirm you are at least 18 years old to continue.');
      return;
    }
    if (!policyRef.current) {
      setError(
        'Could not load the current terms and privacy policy versions. Refresh and try again.',
      );
      return;
    }
    setLoading(true);
    try {
      const user = await googleLogin('mock-google-token-developer', role, undefined, {
        ageConfirmed: true,
        termsAccepted: true,
        policyVersion: policyRef.current,
        referrerCode: referrerCode.trim() || undefined,
      });
      router.push(getDashboardPath(user.role));
    } catch (err: unknown) {
      setSignupsClosed(isSignupsClosedError(err));
      setError(getErrorMessage(err, 'Mock Google signup failed'));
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
        // A config request that hangs must not leave a blank page: give up
        // after 5s and fall back to the waitlist (fail closed).
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch('/api/auth/config', { signal: controller.signal }).finally(() =>
          clearTimeout(timer),
        );
        if (res.ok) {
          const data = await res.json();
          if (data?.signupMode === 'open') setSignupMode('open');
          if (data.googleClientId) {
            setGoogleClientId(data.googleClientId);
            setGoogleEnabled(true);
          }
        }
      } catch (err: unknown) {
        // Silently degrade — Google sign-in button will show as disabled.
        console.error(
          'Auth config fetch failed (signup):',
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        setModeResolved(true);
      }
    };
    fetchConfig();
  }, []);

  // Initialize Google Identity Services for signup when Client ID is resolved
  useEffect(() => {
    // The GIS button mounts into the form, so wait until the form is shown.
    if (!showForm || !googleClientId || googleInitialized.current) return;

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
            // A-034: Google signup is a self-service account creation, so the
            // age/terms checkbox must be confirmed before we hand the token to
            // the API. Without this check, clicking Google would create an
            // account that bypasses the consent the email/password path enforces.
            if (!ageConfirmedRef.current) {
              setError('You must confirm you are at least 18 years old to continue.');
              setLoading(false);
              return;
            }
            if (!policyRef.current) {
              setError(
                'Could not load the current terms and privacy policy versions. Refresh and try again.',
              );
              setLoading(false);
              return;
            }
            setLoading(true);
            // Use roleRef.current to avoid stale closure
            const errorMsg = await handleGoogleCredential(
              response.credential,
              googleLogin,
              roleRef.current,
              {
                ageConfirmed: true,
                termsAccepted: true,
                policyVersion: policyRef.current,
                referrerCode: referrerCodeRef.current.trim() || undefined,
              },
            );
            setLoading(false);
            if (errorMsg.error) {
              setSignupsClosed(errorMsg.closed);
              setError(errorMsg.error);
            } else {
              router.push(getDashboardPath(errorMsg.user?.role));
            }
          },
          auto_select: false,
          context: 'signup',
        });
        googleInitialized.current = true;

        const btn = document.getElementById('google-signup-btn');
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
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
      // The form (and its button slot) unmounts with this effect: initialise
      // again when it comes back, or the Google button stays empty.
      googleInitialized.current = false;
    };
  }, [showForm, googleClientId, googleLogin, router]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSignupsClosed(false);
    const parsed = signupSchema.safeParse({ email, password, ageConfirmed });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Please fix the errors below.');
      return;
    }
    if (!policyVersion) {
      setError(
        'Could not load the current terms and privacy policy versions. Refresh and try again.',
      );
      return;
    }
    setLoading(true);

    try {
      const user = await signup({
        email,
        password,
        role,
        name,
        referrerCode: referrerCode || undefined,
        ageConfirmed,
        termsAccepted: ageConfirmed,
        policyVersion,
        ...(inviteToken ? { inviteToken } : {}),
      });
      router.push(getDashboardPath(user.role));
    } catch (err: unknown) {
      if (isInviteEmailSent(err)) {
        setInviteSentTo(email.trim());
        return;
      }
      // A stale or mismatched link: drop it so the next submit mails a fresh one.
      if (isInviteTokenInvalid(err)) setInviteToken('');
      setSignupsClosed(isSignupsClosedError(err));
      setError(getErrorMessage(err, 'Signup failed'));
    } finally {
      setLoading(false);
    }
  };

  if (inviteSentTo) {
    return (
      <AuthShell>
        <div className="w-full max-w-md" role="status">
          <h1 className="font-serif text-[26px] font-normal text-surface-950 mb-1.5">
            Check your inbox
          </h1>
          <p className="text-surface-600 text-sm leading-6">
            We emailed a link to <strong className="text-surface-900">{inviteSentTo}</strong>. Open
            it within 24 hours to finish creating your account. Only that inbox can use your invite.
          </p>
          <button
            type="button"
            className="mt-6 text-sm font-medium text-surface-700 underline underline-offset-2"
            onClick={() => setInviteSentTo('')}
          >
            Use a different email
          </button>
        </div>
      </AuthShell>
    );
  }

  if (!showForm && !modeResolved) {
    return (
      <AuthShell>
        <p role="status" aria-label="Loading" className="text-surface-500 text-sm">
          Loading…
        </p>
      </AuthShell>
    );
  }

  if (!showForm) {
    return (
      <AuthShell>
        <SignupWaitlistGate role={role} onHaveInvite={() => setInviteRevealed(true)} />
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <div className="w-full max-w-md">
        <div className="auth-form-frame">
          <h1 className="font-serif text-[26px] font-normal text-surface-950 mb-1.5">
            Create your account
          </h1>
          <p className="text-surface-500 text-sm mb-8">
            {signupMode === 'open'
              ? 'Ateva is in private beta.'
              : 'Use the email address your invite was sent to.'}
          </p>

          {/* Role toggle — Notion-style segmented control */}
          <fieldset
            className="grid grid-cols-2 gap-0.5 bg-surface-100 p-1 rounded-xl mb-7"
            aria-label="Account type"
          >
            <label
              className={`cursor-pointer py-2.5 px-4 rounded-lg text-center text-sm font-medium transition-all has-[:focus-visible]:outline-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 ${
                role === 'developer'
                  ? 'bg-white text-surface-900 shadow-sm'
                  : 'text-surface-600 hover:text-surface-800'
              }`}
            >
              <input
                type="radio"
                name="account-type"
                value="developer"
                checked={role === 'developer'}
                onChange={() => setRole('developer')}
                className="sr-only focus:ring-2 focus:ring-brand-500 focus:ring-offset-2"
              />
              Developer
            </label>
            <label
              className={`cursor-pointer py-2.5 px-4 rounded-lg text-center text-sm font-medium transition-all has-[:focus-visible]:outline-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 ${
                role === 'advertiser'
                  ? 'bg-white text-surface-900 shadow-sm'
                  : 'text-surface-600 hover:text-surface-800'
              }`}
            >
              <input
                type="radio"
                name="account-type"
                value="advertiser"
                checked={role === 'advertiser'}
                onChange={() => setRole('advertiser')}
                className="sr-only focus:ring-2 focus:ring-brand-500 focus:ring-offset-2"
              />
              Advertiser
            </label>
          </fieldset>

          {error && (
            <div
              className="bg-red-50 border border-red-200/60 rounded-xl p-3.5 mb-5"
              role="alert"
              aria-live="polite"
            >
              <p className="text-red-700 text-sm">{error}</p>
              {signupsClosed && (
                <button
                  type="button"
                  className="mt-2 text-sm font-medium text-red-800 underline underline-offset-2"
                  onClick={() => {
                    setError('');
                    setSignupsClosed(false);
                    setInviteRevealed(false);
                    setSignupMode('waitlist');
                  }}
                >
                  Join the waitlist instead
                </button>
              )}
            </div>
          )}

          <form className="space-y-5" onSubmit={handleSubmit} role="form" aria-label="Sign up form">
            {role === 'advertiser' && (
              <div>
                <label
                  htmlFor="signup-company-name"
                  className="text-surface-700 text-sm font-medium mb-1.5 block"
                >
                  Company name
                </label>
                <input
                  id="signup-company-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="My Company"
                  autoComplete="organization"

                  className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                />
              </div>
            )}
            <div>
              <label
                htmlFor="signup-email"
                className="text-surface-700 text-sm font-medium mb-1.5 block"
              >
                Email
              </label>
              <input
                id="signup-email"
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
              <label
                htmlFor="signup-password"
                className="text-surface-700 text-sm font-medium mb-1.5 block"
              >
                Password
              </label>
              <input
                id="signup-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                required
                autoComplete="new-password"
                minLength={8}

                className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
              />
            </div>
            {role === 'developer' && (
              <div>
                <label
                  htmlFor="signup-referral-code"
                  className="text-surface-700 text-sm font-medium mb-1.5 block"
                >
                  Referral code <span className="text-surface-400 font-normal">(optional)</span>
                </label>
                <input
                  id="signup-referral-code"
                  type="text"
                  value={referrerCode}
                  onChange={(e) => setReferrerCode(e.target.value)}
                  placeholder="A friend’s referral code"
                  autoComplete="off"

                  className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                />
              </div>
            )}
            <label
              htmlFor="signup-age-confirmation"
              className="flex items-start gap-2.5 text-surface-600 text-xs leading-relaxed cursor-pointer"
            >
              <input
                id="signup-age-confirmation"
                type="checkbox"
                checked={ageConfirmed}
                onChange={(e) => setAgeConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-surface-300 text-brand-500 focus:ring-2 focus:ring-brand-500/30"
                required
              />
              <span>
                I confirm that I am at least 18 years old and have read the{' '}
                <Link
                  href="/terms"
                  className="text-brand-500 hover:text-brand-600 underline underline-offset-2"
                >
                  Terms of service
                </Link>{' '}
                and{' '}
                <Link
                  href="/privacy"
                  className="text-brand-500 hover:text-brand-600 underline underline-offset-2"
                >
                  Privacy policy
                </Link>
                .
              </span>
            </label>

            <Button
              type="submit"
              variant="brand"
              size="lg"
              isLoading={loading}
              disabled={loading || !ageConfirmed || !policyVersion}
              className="w-full text-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? 'Creating account…' : 'Create account'}
            </Button>
          </form>

          <div className="flex items-center gap-3 my-6">
            <div className="flex-1 h-px bg-surface-200" />
            <span className="text-surface-500 text-xs">or</span>
            <div className="flex-1 h-px bg-surface-200" />
          </div>

          {/* Google Sign-In */}
          {googleEnabled ? (
            <div id="google-signup-btn" className="flex justify-center w-full min-h-[44px]" />
          ) : (
            <p className="text-center text-sm text-surface-500">
              Google sign-up is unavailable. Use your email and password.
            </p>
          )}

          {process.env.NODE_ENV === 'development' && (
            <button
              onClick={handleMockGoogleSignup}
              type="button"
              className="w-full flex items-center justify-center gap-3 bg-surface-50 hover:bg-surface-100/80 border border-surface-200 text-surface-700 font-semibold py-3 rounded-xl text-sm mt-3 transition-all"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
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
              <span>Continue with Mock Google</span>
            </button>
          )}

          <p className="text-surface-500 text-sm text-center mt-7">
            Already have an account?{' '}
            <Link
              href="/auth/login"
              className="text-brand-500 underline underline-offset-2 hover:text-brand-600 font-medium transition-colors"
            >
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </AuthShell>
  );
}

// Google Identity Services types are declared in `@/types/google.d.ts`
