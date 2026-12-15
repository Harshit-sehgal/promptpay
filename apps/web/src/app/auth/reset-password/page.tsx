'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/api/errors';
import { authApi } from '@/lib/api/services';

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [token] = useState(() => searchParams.get('token') || '');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('token')) return;
    url.searchParams.delete('token');
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, []);

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }

    setLoading(true);
    try {
      await authApi.resetPassword(token, password);
      setDone(true);
      setTimeout(() => router.push('/auth/login'), 2500);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'We couldn’t reset your password. The link may have expired.'));
    } finally {
      setLoading(false);
    }
  };

  if (!token) {
    return (
      <div className="bg-red-50 border border-red-200/60 rounded-xl p-4">
        <p className="text-red-700 text-sm">
          Missing reset token. Please use the link from your email, or{' '}
          <Link href="/auth/forgot-password" className="font-medium underline">
            request a new one
          </Link>
          .
        </p>
      </div>
    );
  }

  if (done) {
    return (
      <p role="status" className="text-surface-800 text-sm leading-6">
        Your password is reset and every session is signed out. Taking you to sign in…
      </p>
    );
  }

  return (
    <>
      {error && (
        <div
          className="bg-red-50 border border-red-200/60 rounded-xl p-3.5 mb-5"
          role="alert"
          aria-live="polite"
        >
          <p className="text-red-700 text-sm">{error}</p>
        </div>
      )}

      <form
        className="space-y-5"
        onSubmit={handleSubmit}
        role="form"
        aria-label="Reset password form"
      >
        <div>
          <label
            htmlFor="reset-password-new"
            className="text-surface-700 text-sm font-medium mb-1.5 block"
          >
            New password
          </label>
          <input
            id="reset-password-new"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            required
            minLength={8}
            autoComplete="new-password"

            className="w-full rounded-xl border border-surface-200 bg-surface-50 px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
          />
        </div>
        <div>
          <label
            htmlFor="reset-password-confirm"
            className="text-surface-700 text-sm font-medium mb-1.5 block"
          >
            Confirm new password
          </label>
          <input
            id="reset-password-confirm"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="••••••••"
            required
            minLength={8}
            autoComplete="new-password"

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
          {loading ? 'Resetting…' : 'Reset password'}
        </Button>
      </form>
    </>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthShell>
      <div className="w-full max-w-md">
        <div className="auth-form-frame">
          <h1 className="font-serif text-[26px] font-normal text-surface-950 mb-1.5">
            Choose a new password
          </h1>
          <p className="text-surface-500 text-sm mb-8">Minimum 8 characters.</p>

          <Suspense fallback={<p className="text-surface-500 text-sm">Loading…</p>}>
            <ResetPasswordForm />
          </Suspense>

          <p className="text-surface-500 text-sm text-center mt-7">
            <Link
              href="/auth/login"
              className="text-brand-500 underline underline-offset-2 hover:text-brand-600 font-medium transition-colors"
            >
              Back to sign in
            </Link>
          </p>
        </div>
      </div>
    </AuthShell>
  );
}
