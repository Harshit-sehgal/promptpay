// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/api/client';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ConsentRePrompt from './consent-reprompt';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('@/lib/api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

describe('ConsentRePrompt', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation(async (url: string) =>
      url === '/consent/stale'
        ? ({ data: ['terms_of_service'] } as never)
        : ({ data: { terms_of_service: '2026-07-16' } } as never),
    );
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('says so when accepting fails, instead of doing nothing', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('offline'));
    render(<ConsentRePrompt />);

    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));

    expect((await screen.findByText(/couldn’t save/i)).textContent).toContain('try again');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
  });
});
