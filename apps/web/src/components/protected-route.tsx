'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { LoadingSpinner } from '@/components/loading-spinner';
import { useAuth } from '@/lib/auth-context';
import { getDashboardPath } from '@/lib/auth-routing';
import { humanizeEnum } from '@/lib/format';
import { canOpenPath, type RoleNavItem } from '@/lib/nav-access';

export function ProtectedRoute({
  children,
  allowedRoles,
  navItems,
}: {
  children: React.ReactNode;
  allowedRoles?: string[];
  /** Per-page role limits (`roles` on an entry); see `canOpenPath`. */
  navItems?: RoleNavItem[];
}) {
  const { user, isLoading, isAuthenticated } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      router.replace(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    }
  }, [isLoading, isAuthenticated, router]);

  if (isLoading || !isAuthenticated) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="min-h-screen flex items-center justify-center"
      >
        <LoadingSpinner size="lg" />
      </main>
    );
  }

  if (
    user &&
    ((allowedRoles && !allowedRoles.includes(user.role)) ||
      (navItems && !canOpenPath(pathname, navItems, user.role)))
  ) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="flex min-h-screen items-center justify-center bg-[var(--page)] px-6"
      >
        <div className="max-w-md rounded-2xl border border-[var(--hair)] bg-[var(--solid)] p-6">
          <h2 className="mb-2 text-base font-semibold text-[var(--ink)]">Access denied</h2>
          <p className="text-sm text-[var(--copy)]">
            Your account role ({humanizeEnum(user.role)}) does not have access to this page.
          </p>
          <div className="mt-4">
            <Link
              href={getDashboardPath(user.role)}
              className="dash-btn dash-btn--secondary dash-btn--sm"
            >
              Return to your dashboard
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return <>{children}</>;
}
