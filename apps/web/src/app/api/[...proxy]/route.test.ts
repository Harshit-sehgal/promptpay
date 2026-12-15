import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DELETE, GET, POST } from './route';

const BASE = 'https://app.example';

type ReqInit = { method?: string; body?: string; headers?: HeadersInit };

function makeReq(path: string, init: ReqInit = {}): NextRequest {
  const method = init.method ?? (init.body ? 'POST' : 'GET');
  return new NextRequest(new URL(BASE + path), {
    method,
    body: init.body,
    headers: { origin: BASE, ...(init.headers ?? {}) },
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-chars-long!';
const TEST_JWT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4mwTmn+U56X+qoCNYMdI
BKKzBOdk80n4+3Uuy0xn7CuPMSH0sqVOWYpTI0TsN+IhOjkRmmjWCedIE0YWexnl
kQyW6fpGIuoZdV+eM1pcc/9fdpYg+QXJR4/FHHnVqhdV/6pTv7LyUlX/DBi1wqJV
RIzT9+t+t6CJYbxto6dKKbPd/RLlK7WOpYEYZyceqTkYmnRrykVJ/gzu5CvU+G9q
i3bV9nKQHzKwygjeCB6GrGj01a2UC/cSeGUPk5u9CJZyt6xhOU5+vkp93lXd/miw
gof3a82t/8tncdL9XsSThXyuQbeTTMVUQFo3UVAyPhyXVYwi7aZcOWxlJ4j0AJYj
WwIDAQAB
-----END PUBLIC KEY-----`;

describe('proxy allowlist + response scrubbing (A-004, A-005, A-027)', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.JWT_PUBLIC_KEY = TEST_JWT_PUBLIC_KEY;
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    delete process.env.JWT_SECRET;
    delete process.env.JWT_PUBLIC_KEY;
    vi.unstubAllGlobals();
  });

  it('forwards /developer/delete-account (A-004)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(
      makeReq('/api/developer/delete-account', {
        body: JSON.stringify({ confirmation: 'DELETE_MY_ACCOUNT' }),
      }),
    );

    expect(res.status).toBe(200);
    const calledUrl = (fetchMock.mock.calls[0][0] as string) ?? '';
    expect(calledUrl).toContain('/developer/delete-account');
  });

  it('forwards /admin/devices/:id/recovery-token (A-027)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ token: 'abc' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(
      makeReq('/api/admin/devices/device-uuid/recovery-token', {
        body: JSON.stringify({ userId: 'u', reason: 'lost' }),
      }),
    );

    expect(res.status).toBe(200);
    const calledUrl = (fetchMock.mock.calls[0][0] as string) ?? '';
    expect(calledUrl).toContain('/admin/devices/device-uuid/recovery-token');
  });

  it('forwards /admin/devices lookup (A-027)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ devices: [], total: 0 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(makeReq('/api/admin/devices?search=dev%40example.com'));

    expect(res.status).toBe(200);
    const calledUrl = (fetchMock.mock.calls[0][0] as string) ?? '';
    expect(calledUrl).toContain('/admin/devices?search=dev%40example.com');
  });

  it('forwards runtime payout readiness', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ providers: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(makeReq('/api/payout/providers'));

    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0][0] as string).toContain('/payout/providers');
  });

  it('forwards Stripe onboarding with the action-scoped step-up token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        accountId: 'acct_123',
        onboardingUrl: 'https://connect.stripe.com/setup/test',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(
      makeReq('/api/payout/stripe-connect/onboarding', {
        body: JSON.stringify({
          refreshUrl: 'https://app.example/developer/payouts?stripe_status=refresh',
          returnUrl: 'https://app.example/developer/payouts?stripe_status=success',
        }),
        headers: { 'x-step-up-token': 'signed-step-up' },
      }),
    );

    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0][0] as string).toContain('/payout/stripe-connect/onboarding');
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      'x-step-up-token': 'signed-step-up',
    });
  });

  it('forwards payout method removal with the action-scoped step-up token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ removed: true }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await DELETE(
      makeReq('/api/payout/method/550e8400-e29b-41d4-a716-446655440000', {
        method: 'DELETE',
        headers: { 'x-step-up-token': 'signed-step-up' },
      }),
    );

    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0][0] as string).toContain(
      '/payout/method/550e8400-e29b-41d4-a716-446655440000',
    );
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      'x-step-up-token': 'signed-step-up',
    });
  });

  it('passes a CSV download through with its filename', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('campaign_name\n"Spring"', {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="campaign-report.csv"',
          },
        }),
      ),
    );

    const res = await GET(makeReq('/api/advertiser/reports/export?format=csv'));

    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="campaign-report.csv"',
    );
    expect(await res.text()).toContain('Spring');
  });

  it('never serves an upstream text body as an HTML page', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('<script>alert(1)</script>', { headers: { 'content-type': 'text/html' } }),
        ),
    );

    const res = await GET(makeReq('/api/advertiser/reports/export?format=csv'));

    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('gives up on a hung API instead of hanging the dashboard', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) =>
              init.signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              ),
            ),
        ),
      );
      const pending = GET(makeReq('/api/developer/dashboard'));
      await vi.advanceTimersByTimeAsync(16_000);
      const res = await pending;
      expect(res.status).toBe(504);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['GET', '/api/advertiser/reports/export?format=csv'],
    ['GET', '/api/admin/people/export?kind=users'],
    ['POST', '/api/developer/export-data'],
    ['POST', '/api/advertiser/export-data'],
  ])('lets a slow export %s %s run past 15 s, up to 2 minutes', async (method, path) => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) =>
              init.signal?.addEventListener('abort', () => {
                aborted = true;
                reject(new DOMException('aborted', 'AbortError'));
              }),
            ),
        ),
      );
      const pending = method === 'GET' ? GET(makeReq(path)) : POST(makeReq(path, { body: '{}' }));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(110_000);
      expect((await pending).status).toBe(504);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers 502 when the API cannot be reached, like the auth handlers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    const res = await GET(makeReq('/api/developer/dashboard'));

    expect(res.status).toBe(502);
  });

  it('keeps the upstream status when its JSON body is empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('', { status: 401, headers: { 'content-type': 'application/json' } }),
        ),
    );

    const res = await GET(makeReq('/api/developer/dashboard'));

    expect(res.status).toBe(401);
  });

  it('rejects paths outside the allowlist with 403', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makeReq('/api/auth/signup', { body: JSON.stringify({ email: 'x' }) }));

    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves the TOTP setup secret for /auth/2fa/setup (A-005)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ secret: 'TOTPSECRET', otpauthUrl: 'otp://x' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makeReq('/api/auth/2fa/setup'));
    const body = (await res.json()) as Record<string, unknown>;

    expect(body.secret).toBe('TOTPSECRET');
    expect(body.otpauthUrl).toBe('otp://x');
  });

  it('strips unrelated secret fields from other routes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ secret: 'LEAK', name: 'dev', eventSecret: 'evt' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(makeReq('/api/developer/settings'));
    const body = (await res.json()) as Record<string, unknown>;

    expect(body.secret).toBeUndefined();
    expect(body.eventSecret).toBeUndefined();
    expect(body.name).toBe('dev');
  });

  it('strips a broad family of secret-shaped fields (token/apiKey/privateKey/reset)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        token: 'jwt',
        apiKey: 'wl_xxx',
        apiSecret: 'sec',
        privateKey: 'pk',
        private_key: 'pk2',
        resetToken: 'rt',
        verificationToken: 'vt',
        mnemonic: 'word word',
        passwordResetToken: 'prt',
        name: 'dev',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(makeReq('/api/developer/settings'));
    const body = (await res.json()) as Record<string, unknown>;

    expect(body.token).toBeUndefined();
    expect(body.apiKey).toBeUndefined();
    expect(body.apiSecret).toBeUndefined();
    expect(body.privateKey).toBeUndefined();
    expect(body.private_key).toBeUndefined();
    expect(body.resetToken).toBeUndefined();
    expect(body.verificationToken).toBeUndefined();
    expect(body.mnemonic).toBeUndefined();
    expect(body.passwordResetToken).toBeUndefined();
    expect(body.name).toBe('dev');
  });

  it('still forwards intentional one-time display fields (recoverySupportToken/plainKey)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ recoverySupportToken: 'once', plainKey: 'wl_abc', name: 'dev' }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(makeReq('/api/developer/settings'));
    const body = (await res.json()) as Record<string, unknown>;

    expect(body.recoverySupportToken).toBe('once');
    expect(body.plainKey).toBe('wl_abc');
    expect(body.name).toBe('dev');
  });

  it('injects refresh_token only for exact /auth/refresh paths', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await POST(
      makeReq('/api/developer/settings?next=/auth/refresh', {
        body: JSON.stringify({ theme: 'dark' }),
        headers: { cookie: 'refresh_token=secret-refresh' },
      }),
    );
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toEqual({
      theme: 'dark',
    });

    await POST(
      makeReq('/api/auth/refresh', {
        method: 'POST',
        body: '',
        headers: { cookie: 'refresh_token=secret-refresh' },
      }),
    );
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({
      refreshToken: 'secret-refresh',
    });
  });
});
