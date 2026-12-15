import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from './route';

const BASE = 'https://app.example';

function makeReq(init: { cookie?: string } = {}): NextRequest {
  return new NextRequest(new URL(BASE + '/api/auth/refresh'), {
    method: 'POST',
    headers: { origin: BASE, ...(init.cookie ? { cookie: init.cookie } : {}) },
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-chars-long!';

describe('refresh route', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    delete process.env.JWT_SECRET;
    vi.unstubAllGlobals();
  });

  it('rotates both auth cookies on 200 and returns the user', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        user: { id: 'u1', role: 'developer' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makeReq({ cookie: 'refresh_token=old-refresh' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: 'u1', role: 'developer' } });
    const access = res.cookies.getAll().find((c) => c.name.includes('access_token'));
    const refresh = res.cookies.getAll().find((c) => c.name.includes('refresh_token'));
    expect(access?.value).toBe('new-access');
    expect(refresh?.value).toBe('new-refresh');
  });

  it('clears auth cookies when upstream rejects with 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ message: 'Session expired' }, 401)),
    );

    const res = await POST(makeReq({ cookie: 'refresh_token=revoked' }));

    expect(res.status).toBe(401);
    const cleared = res.cookies
      .getAll()
      .filter((c) => c.name.includes('access_token') || c.name.includes('refresh_token'));
    expect(cleared.length).toBeGreaterThan(0);
    for (const c of cleared) {
      expect(c.value).toBe('');
      expect(c.maxAge).toBe(0);
    }
  });

  it('keeps auth cookies intact on upstream 503 with null body and does not throw', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('', { status: 503, headers: {} })),
    );

    const res = await POST(makeReq({ cookie: 'refresh_token=valid' }));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ message: 'Refresh failed' });
    const authCleared = res.cookies
      .getAll()
      .filter((c) => c.name.includes('access_token') || c.name.includes('refresh_token'));
    expect(authCleared.length).toBe(0);
  });

  it('maps network failure (status 0) to 502 without clearing auth cookies', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNRESET')));

    const res = await POST(makeReq({ cookie: 'refresh_token=valid' }));

    expect(res.status).toBe(502);
    const authCleared = res.cookies
      .getAll()
      .filter((c) => c.name.includes('access_token') || c.name.includes('refresh_token'));
    expect(authCleared.length).toBe(0);
  });

  it('returns 502 without setting cookies when upstream 200 omits token strings', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ user: { id: 'u1' } }, 200)));

    const res = await POST(makeReq({ cookie: 'refresh_token=valid' }));

    expect(res.status).toBe(502);
    const authCookies = res.cookies
      .getAll()
      .filter((c) => c.name.includes('access_token') || c.name.includes('refresh_token'));
    expect(authCookies.length).toBe(0);
  });
});
