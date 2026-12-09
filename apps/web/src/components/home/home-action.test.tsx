// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDashboardPath } from '@/lib/auth-routing';
import { cleanup, render, screen } from '@testing-library/react';

import { HomeAction } from './home-action';

const { auth } = vi.hoisted(() => ({
  auth: { current: { isAuthenticated: false, user: null as { role: string } | null } },
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => auth.current,
}));

vi.mock('@ateva/ui', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

describe('HomeAction', () => {
  afterEach(() => {
    cleanup();
    auth.current = { isAuthenticated: false, user: null };
  });

  it('invites a signed-out visitor to join the waitlist', () => {
    render(<HomeAction placement="hero" />);

    const link = screen.getByRole('link', { name: 'Join the waitlist' });
    expect(link.getAttribute('href')).toBe('/#waitlist');
    expect(screen.getByText('Free · private beta · VS Code')).toBeTruthy();
  });

  it('shows a signed-out visitor the developer waitlist form in the close placement', () => {
    render(<HomeAction placement="close" />);

    expect(screen.getByRole('form', { name: 'Developer waitlist signup' })).toBeTruthy();
    // Waitlist-only beta: account creation is offered to invited people only.
    expect(screen.queryByRole('link', { name: /create an account/i })).toBeNull();
    const account = screen.getByRole('link', { name: /create your account/i });
    expect(screen.getByText(/have an invite\?/i)).toBeTruthy();
    expect(account.getAttribute('href')).toBe('/auth/signup?role=developer');
    expect(screen.queryByText('Free · private beta · VS Code')).toBeNull();
  });

  it('keeps the dashboard button for a signed-in visitor in the close placement', () => {
    auth.current = { isAuthenticated: true, user: { role: 'developer' } };
    render(<HomeAction placement="close" />);

    expect(screen.getByRole('link', { name: 'Open dashboard' })).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('sends a signed-in visitor to their dashboard', () => {
    auth.current = { isAuthenticated: true, user: { role: 'advertiser' } };
    render(<HomeAction placement="hero" />);

    const link = screen.getByRole('link', { name: 'Open dashboard' });
    expect(link.getAttribute('href')).toBe(getDashboardPath('advertiser'));
    expect(screen.queryByText('Free · private beta · VS Code')).toBeNull();
  });
});
