// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '@/lib/api/services';
import { useAuth } from '@/lib/auth-context';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import AdminUsersPage from './page';

const restrictedDeveloper = {
  id: 'dev-restricted',
  email: 'dev@example.com',
  name: 'Dev User',
  role: 'developer',
  status: 'restricted',
  trustLevel: 'restricted',
  trustScore: 30,
  openFlags: 1,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const peerAdmin = {
  id: 'admin-peer',
  email: 'peer@example.com',
  name: 'Peer Admin',
  role: 'admin',
  status: 'active',
  trustLevel: 'verified',
  trustScore: 95,
  openFlags: 0,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const superAdmin = {
  id: 'sa-1',
  email: 'owner@example.com',
  name: 'Owner',
  role: 'super_admin',
  status: 'active',
  trustLevel: 'verified',
  trustScore: 100,
  openFlags: 0,
  createdAt: '2026-07-01T00:00:00.000Z',
};

vi.mock('@/lib/api/services', () => ({
  adminApi: {
    getUsers: vi.fn(),
    setUserStatus: vi.fn().mockResolvedValue({}),
    eraseUser: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/components', () => ({
  LoadingSpinner: () => null,
  StatusBadge: ({ status }: { status: string }) => createElement('span', null, status),
}));

describe('AdminUsersPage', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/admin/users');
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'admin-self', email: 'me@example.com', role: 'admin' },
    } as never);
    vi.mocked(adminApi.getUsers).mockReset();
    vi.mocked(adminApi.setUserStatus).mockClear();
    vi.mocked(adminApi.eraseUser).mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/admin/users');
    cleanup();
  });

  it('hydrates initial search from ?search= query param and includes super_admin filter', async () => {
    window.history.replaceState({}, '', '/admin/users?search=fraud%40example.com');
    vi.mocked(adminApi.getUsers).mockResolvedValue({ data: [] } as never);

    render(createElement(AdminUsersPage));

    const searchInput = screen.getByPlaceholderText('Email or name…') as HTMLInputElement;
    expect(searchInput.value).toBe('fraud@example.com');

    await waitFor(() =>
      expect(adminApi.getUsers).toHaveBeenCalledWith({
        search: 'fraud@example.com',
        role: undefined,
      }),
    );

    const roleSelect = screen.getByLabelText('Role') as HTMLSelectElement;
    expect(within(roleSelect).getByRole('option', { name: 'Super admin' })).toBeTruthy();
  });

  it('offers Unrestrict and Ban for restricted users and enforces admin peer restrictions', async () => {
    vi.mocked(adminApi.getUsers).mockResolvedValue({
      data: [restrictedDeveloper, peerAdmin, superAdmin],
    } as never);

    render(createElement(AdminUsersPage));

    const devRow = (await screen.findByText('dev@example.com')).closest('tr')!;
    expect(within(devRow).getByRole('button', { name: 'Ban' })).toBeTruthy();
    const unrestrictBtn = within(devRow).getByRole('button', { name: 'Unrestrict' });
    fireEvent.click(unrestrictBtn);

    expect(screen.getByRole('dialog', { name: 'Remove restriction' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(adminApi.setUserStatus).toHaveBeenCalledWith('dev-restricted', 'active'),
    );

    // An admin cannot ban, restrict, or erase peer admins or super admins.
    const peerAdminRow = screen.getByText('peer@example.com').closest('tr')!;
    expect(within(peerAdminRow).queryByRole('button')).toBeNull();
    const superAdminRow = screen.getByText('owner@example.com').closest('tr')!;
    expect(within(superAdminRow).queryByRole('button')).toBeNull();
  });

  it('allows super_admin to manage peer admins while still hiding Erase', async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'sa-1', email: 'owner@example.com', role: 'super_admin' },
    } as never);
    vi.mocked(adminApi.getUsers).mockResolvedValue({
      data: [peerAdmin, superAdmin],
    } as never);

    render(createElement(AdminUsersPage));

    const peerAdminRow = (await screen.findByText('peer@example.com')).closest('tr')!;
    expect(within(peerAdminRow).getByRole('button', { name: 'Restrict' })).toBeTruthy();
    expect(within(peerAdminRow).getByRole('button', { name: 'Ban' })).toBeTruthy();
    expect(within(peerAdminRow).queryByRole('button', { name: 'Erase' })).toBeNull();

    // Super admin cannot self-manage.
    const selfRow = screen.getByText('owner@example.com').closest('tr')!;
    expect(within(selfRow).queryByRole('button')).toBeNull();
  });
});
