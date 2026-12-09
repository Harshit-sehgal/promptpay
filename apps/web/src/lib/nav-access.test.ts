import { describe, expect, it } from 'vitest';

import { canOpenPath, type RoleNavItem } from './nav-access';

const ADMIN_ONLY = ['admin', 'super_admin'];
const nav: RoleNavItem[] = [
  { label: 'Overview', href: '/admin', roles: ADMIN_ONLY },
  { label: 'Device recovery', href: '/admin/devices' },
  { label: 'Payout requests', href: '/admin/payouts', roles: ADMIN_ONLY },
  { label: 'Fenced payout accounts', href: '/admin/payouts/fenced', roles: ADMIN_ONLY },
  { label: 'Account security', href: '/admin/security' },
];

describe('canOpenPath', () => {
  it('lets support open only the pages the API lets it use', () => {
    expect(canOpenPath('/admin/devices', nav, 'support')).toBe(true);
    expect(canOpenPath('/admin/security', nav, 'support')).toBe(true);
    expect(canOpenPath('/admin', nav, 'support')).toBe(false);
    expect(canOpenPath('/admin/payouts/fenced', nav, 'support')).toBe(false);
    // A page not in the nav falls under its nearest parent entry.
    expect(canOpenPath('/admin/people/abc', nav, 'support')).toBe(false);
  });

  it('leaves admins every page', () => {
    for (const path of ['/admin', '/admin/devices', '/admin/payouts/fenced', '/admin/security']) {
      expect(canOpenPath(path, nav, 'admin')).toBe(true);
    }
  });
});
