// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { ProtectedRoute } from './protected-route';

let pathname = '/admin';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => pathname,
}));
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { role: 'support' }, isLoading: false, isAuthenticated: true }),
}));

const nav = [
  { label: 'Overview', href: '/admin', roles: ['admin', 'super_admin'] },
  { label: 'Device recovery', href: '/admin/devices' },
];

describe('ProtectedRoute page access', () => {
  afterEach(cleanup);

  it('refuses a support user on an admin-only page', () => {
    pathname = '/admin';
    render(
      <ProtectedRoute allowedRoles={['admin', 'super_admin', 'support']} navItems={nav}>
        <p>overview</p>
      </ProtectedRoute>,
    );
    expect(screen.getByText('Access denied')).toBeTruthy();
    expect(screen.queryByText('overview')).toBeNull();
  });

  it('lets a support user open device recovery', () => {
    pathname = '/admin/devices';
    render(
      <ProtectedRoute allowedRoles={['admin', 'super_admin', 'support']} navItems={nav}>
        <p>devices</p>
      </ProtectedRoute>,
    );
    expect(screen.getByText('devices')).toBeTruthy();
  });
});
