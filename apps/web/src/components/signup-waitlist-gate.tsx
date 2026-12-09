import Link from 'next/link';
import { WaitlistSignup } from '@/components/waitlist-signup';
import type { SignupRole } from '@/lib/auth-routing';

/** The API refuses new accounts with this code while the beta is waitlist-only. */
export const SIGNUPS_CLOSED_CODE = 'SIGNUPS_CLOSED';

/** True only for the API's waitlist refusal (403 + `SIGNUPS_CLOSED`). */
export function isSignupsClosedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const response = (error as { response?: { status?: unknown; data?: { code?: unknown } } })
    .response;
  return response?.status === 403 && response.data?.code === SIGNUPS_CLOSED_CODE;
}

/**
 * What `/auth/signup` shows while new accounts are invite-only: the waitlist
 * for the visitor's account type, and a way through for people who already
 * hold an invite. The API enforces the rule; this only routes people.
 */
export function SignupWaitlistGate({
  role,
  onHaveInvite,
}: {
  role: SignupRole;
  onHaveInvite: () => void;
}) {
  return (
    <div className="w-full max-w-md">
      <div className="auth-form-frame rounded-3xl border border-surface-200/70 bg-white p-6 sm:p-8 lg:rounded-none lg:border-0 lg:p-0">
        <h1 className="font-serif text-[26px] font-normal text-surface-950 mb-1.5 tracking-tight">
          Beta access is invite-only
        </h1>
        <p className="text-surface-500 text-sm mb-8">
          Join the waitlist and we&rsquo;ll email you when your access is ready.
        </p>
        <WaitlistSignup audience={role === 'advertiser' ? 'advertiser' : 'developer'} />
        <div className="mt-8 space-y-2 text-sm text-surface-600">
          <p>
            Have an invite?{' '}
            <button
              type="button"
              onClick={onHaveInvite}
              className="font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800"
            >
              Create your account
            </button>
          </p>
          <p>
            Already have an account?{' '}
            <Link
              href="/auth/login"
              className="font-medium text-brand-700 underline underline-offset-2"
            >
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
