import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from './route';

const BASE = 'https://app.example';

function makeReq(body: unknown): NextRequest {
  return new NextRequest(new URL(BASE + '/api/auth/signup'), {
    method: 'POST',
    headers: { origin: BASE, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Waitlist beta: an invited email/password signup is answered 202 with a link
// mailed to the inbox. There is no account and no token, so the BFF must pass
// the 202 through and set no auth cookies (and not call /auth/me).
describe('signup route: invite link mailed instead of an account', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-chars-long!';
  });
  afterEach(() => {
    delete process.env.JWT_SECRET;
    vi.unstubAllGlobals();
  });

  it('passes the 202 and its body through without cookies or a profile fetch', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      json(202, {
        inviteEmailSent: true,
        code: 'INVITE_EMAIL_SENT',
        message: 'Check your inbox.',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makeReq({ email: 'friend@example.com', password: 'x' }));

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ code: 'INVITE_EMAIL_SENT' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const authCookies = res.cookies
      .getAll()
      .filter((c) => c.name.includes('access_token') || c.name.includes('refresh_token'));
    expect(authCookies).toEqual([]);
  });

  it('passes an invalid-link refusal through with its code', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          json(400, { statusCode: 400, code: 'INVITE_TOKEN_INVALID', message: 'bad link' }),
        ),
    );
    const res = await POST(makeReq({ email: 'friend@example.com', inviteToken: 'x' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'INVITE_TOKEN_INVALID' });
  });
});
