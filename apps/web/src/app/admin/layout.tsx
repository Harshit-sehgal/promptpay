import type { Metadata } from 'next';

/**
 * Admin console shell.
 *
 * Deliberately a Server Component. It has no hooks and no event handlers —
 * it only composes client children, which a Server Component may do — and
 * dropping `'use client'` is what allows it to export `metadata`. While it
 * was a Client Component every page beneath it inherited the root layout's
 * marketing title, so a user with several tabs open saw the same string on
 * all of them.
 *
 * `title.template` lets any future Server Component page below set its own
 * title and have it suffixed consistently.
 */
export const metadata: Metadata = {
  title: { template: '%s · Ateva', default: 'Admin · Ateva' },
  description: 'Operations console for Ateva: payouts, fraud review, ledger and platform health.',
  // Defence in depth alongside robots.ts — an authenticated surface.
  robots: { index: false, follow: false },
};

import { DashboardShell } from '@/components/dash';
import { ProtectedRoute } from '@/components/protected-route';
import { StepUpProvider } from '@/components/step-up-provider';
import type { RoleNavItem } from '@/lib/nav-access';

// Support may open only the pages whose API calls admit it (device recovery,
// its own 2FA); every other entry, and the pages beneath it, is admin-only.
const ADMIN_ONLY = ['admin', 'super_admin'];

const ADMIN_NAV: RoleNavItem[] = [
  { label: 'Overview', href: '/admin', roles: ADMIN_ONLY },
  { label: 'Metrics', href: '/admin/metrics', section: 'Operations', roles: ADMIN_ONLY },
  { label: 'Operations', href: '/admin/operations', section: 'Operations', roles: ADMIN_ONLY },
  { label: 'Audit log', href: '/admin/audit', section: 'Operations', roles: ADMIN_ONLY },
  { label: 'All people', href: '/admin/people', section: 'People', roles: ADMIN_ONLY },
  { label: 'Users', href: '/admin/users', section: 'People', roles: ADMIN_ONLY },
  { label: 'Waitlist', href: '/admin/waitlist', section: 'People', roles: ADMIN_ONLY },
  {
    label: 'Campaign approvals',
    href: '/admin/campaigns',
    section: 'Campaigns',
    roles: ADMIN_ONLY,
  },
  { label: 'Fraud review', href: '/admin/fraud', section: 'Risk', roles: ADMIN_ONLY },
  { label: 'Device recovery', href: '/admin/devices', section: 'Risk' },
  { label: 'Payout requests', href: '/admin/payouts', section: 'Money', roles: ADMIN_ONLY },
  {
    label: 'Fenced payout accounts',
    href: '/admin/payouts/fenced',
    section: 'Money',
    roles: ADMIN_ONLY,
  },
  { label: 'Recovery debt', href: '/admin/recovery-debt', section: 'Money', roles: ADMIN_ONLY },
  { label: 'Ledger', href: '/admin/ledger', section: 'Money', roles: ADMIN_ONLY },
  // A-099: admins need a reachable 2FA enrolment surface. The developer
  // settings page is role-gated, so without this an administrator can never
  // satisfy AdminMfaStepUpGuard and every admin write fails in production.
  { label: 'Account security', href: '/admin/security', section: 'Account' },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute allowedRoles={['admin', 'super_admin', 'support']} navItems={ADMIN_NAV}>
      <StepUpProvider>
        {/* Admin surfaces are authenticated and must never be indexed by search
          engines or appear in sitemaps. */}
        <meta name="robots" content="noindex, nofollow" />
        <DashboardShell workspace="Admin" navItems={ADMIN_NAV} modifier="admin">
          {children}
        </DashboardShell>
      </StepUpProvider>
    </ProtectedRoute>
  );
}
