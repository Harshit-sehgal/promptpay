// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { isSignupsClosedError, SignupWaitlistGate } from './signup-waitlist-gate';

vi.mock('@ateva/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

afterEach(cleanup);

describe('SignupWaitlistGate', () => {
  it('offers the developer waitlist and a way in for invited people', () => {
    const onHaveInvite = vi.fn();
    render(<SignupWaitlistGate role="developer" onHaveInvite={onHaveInvite} />);

    expect(screen.getByRole('heading', { name: /invite-only/i })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Developer waitlist signup' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /create your account/i }));
    expect(onHaveInvite).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: /sign in/i }).getAttribute('href')).toBe('/auth/login');
  });

  it('offers the advertiser waitlist to advertisers', () => {
    render(<SignupWaitlistGate role="advertiser" onHaveInvite={vi.fn()} />);
    expect(screen.getByRole('form', { name: 'Advertiser waitlist signup' })).toBeTruthy();
  });
});

describe('isSignupsClosedError', () => {
  it('recognizes the API waitlist refusal', () => {
    expect(
      isSignupsClosedError({ response: { status: 403, data: { code: 'SIGNUPS_CLOSED' } } }),
    ).toBe(true);
  });

  it.each([
    ['another 403', { response: { status: 403, data: { code: 'FORBIDDEN' } } }],
    ['a 409', { response: { status: 409, data: { code: 'SIGNUPS_CLOSED' } } }],
    ['a network error', new Error('offline')],
    ['nothing', undefined],
    ['a string', 'SIGNUPS_CLOSED'],
  ])('ignores %s', (_label, error) => {
    expect(isSignupsClosedError(error)).toBe(false);
  });
});
