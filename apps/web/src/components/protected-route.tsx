'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { LoadingSpinner } from '@/components/loading-spinner';
import { useAuth } from '@/lib/auth-context';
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
        className="min-h-screen flex items-center justify-center bg-ink-900 px-6"
      >
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 max-w-md">
          <h2 className="text-red-400 font-semibold mb-2">Access denied</h2>
          <p className="text-ink-300 text-sm">
            Your account role ({user.role}) does not have access to this page.
          </p>
        </div>
      </main>
    );
  }

  return <>{children}</>;
}
