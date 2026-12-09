'use client';

import { SiteHeader } from '@/components/site-header';
import { useAuth } from '@/lib/auth-context';
import { getDashboardPath } from '@/lib/auth-routing';

/* The homepage is a server component, so the auth-aware header props are
   computed here. */
export function HomeHeader() {
  const { isAuthenticated, user } = useAuth();
  const signedIn = isAuthenticated && !!user;

  return (
    <SiteHeader
      primaryHref={signedIn ? getDashboardPath(user?.role) : '/#waitlist'}
      primaryLabel={signedIn ? 'Open dashboard' : 'Join waitlist'}
      primaryShortLabel={signedIn ? 'Dashboard' : 'Join waitlist'}
      showLogin={!signedIn}
    />
  );
}
