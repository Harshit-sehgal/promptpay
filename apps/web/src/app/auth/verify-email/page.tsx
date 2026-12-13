'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { getErrorMessage } from '@/lib/api/errors';
import { authApi } from '@/lib/api/services';

function VerifyEmailContent() {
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
  const [state, setState] = useState<'verifying' | 'success' | 'error'>('verifying');
  const [message, setMessage] = useState('');
  const attempted = useRef(false);

  useEffect(() => {
    if (!token) {
      setState('error');
      setMessage('Missing verification token. Please use the link from your email.');
      return;
    }
    if (attempted.current) return;
    attempted.current = true;

    authApi
      .confirmEmailVerification(token)
      .then((res) => {
        setState('success');
        setMessage(
          res.data?.email ? `${res.data.email} is now verified.` : 'Your email is now verified.',
        );
      })
      .catch((err: unknown) => {
        setState('error');
        setMessage(
          getErrorMessage(err, 'We couldn’t verify your email. The link may have expired.'),
        );
      });
  }, [token]);

  return (
    <>
      {state === 'verifying' && <p className="text-surface-500 text-sm">Verifying your email…</p>}
      {state === 'success' && (
        <p role="status" className="text-surface-800 text-sm leading-6">
          {message}
        </p>
      )}
      {state === 'error' && (
        <p role="alert" className="text-red-700 text-sm leading-6">
          {message}
        </p>
      )}
    </>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthShell>
      <div className="w-full max-w-md">
        <div className="auth-form-frame">
          <h1 className="mb-6 font-serif text-[26px] font-normal text-surface-950">
            Verify your email
          </h1>

          <Suspense fallback={<p className="text-surface-500 text-sm">Loading…</p>}>
            <VerifyEmailContent />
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
