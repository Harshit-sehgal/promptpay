'use client';

import Link from 'next/link';
import { WaitlistSignup } from '@/components/waitlist-signup';
import { useAuth } from '@/lib/auth-context';
import { getDashboardPath } from '@/lib/auth-routing';

/* The homepage's primary action. Signed-in visitors go to their dashboard. The
   server render and signed-out visitors get the developer waitlist: the hero
   links down to it, and the close placement holds the form itself, with account
   signup one link below for people who want to try the beta now. */
export function HomeAction({ placement }: { placement: 'hero' | 'close' }) {
  const { isAuthenticated, user } = useAuth();
  const signedIn = isAuthenticated && user;

  if (signedIn) {
    return (
      <Link className="home-btn" href={getDashboardPath(user.role)}>
        Open dashboard
      </Link>
    );
  }

  if (placement === 'close') {
    return (
      <div className="close-waitlist">
        <WaitlistSignup audience="developer" />
        <p className="close-waitlist__alt">
          Want to try the beta now?{' '}
          <Link href="/auth/signup?role=developer">Create an account</Link>
        </p>
      </div>
    );
  }

  return (
    <>
      <Link className="home-btn" href="/#waitlist">
        Join the waitlist
      </Link>
      <span className="hero-sub">Free · private beta · VS Code</span>
    </>
  );
}
