import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';

import {
  apiBaseUrl,
  applyAuthCookies,
  applyRateLimitIdentity,
  clearAuthCookies,
  COOKIE_REFRESH,
  isSecure,
  rateLimitIdentity,
  readAuthCookie,
} from '../_lib/cookies';
import { rejectCrossOriginMutation } from '../_lib/request-guards';
import { fetchApiJson, upstreamStatus } from '../_lib/upstream';

export async function POST(req: NextRequest) {
  try {
    const blockedOrigin = rejectCrossOriginMutation(req);
    if (blockedOrigin) return blockedOrigin;

    // Read the refresh token from the httpOnly cookie.
    const refreshToken = readAuthCookie(req, COOKIE_REFRESH, isSecure(req.headers));
    if (!refreshToken) {
      return NextResponse.json({ message: 'No refresh token' }, { status: 401 });
    }
    const identity = rateLimitIdentity(req);

    const apiRes = await fetchApiJson(`${apiBaseUrl()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...identity.headers },
      body: JSON.stringify({ refreshToken }),
    });
    const data =
      apiRes.data && typeof apiRes.data === 'object'
        ? (apiRes.data as Record<string, unknown>)
        : null;
    if (!apiRes.ok) {
      const message =
        typeof data?.message === 'string' && data.message ? data.message : 'Refresh failed';
      const errorRes = NextResponse.json({ message }, { status: upstreamStatus(apiRes.status) });
      // Clear cookies only on definitive auth rejection (401/403). Keep
      // 30-day session cookies intact across transient 5xx/429/network errors.
      const finalRes =
        apiRes.status === 401 || apiRes.status === 403
          ? clearAuthCookies(errorRes, req.headers)
          : errorRes;
      return applyRateLimitIdentity(finalRes, identity, req.headers);
    }

    const accessToken =
      typeof data?.accessToken === 'string' && data.accessToken ? data.accessToken : null;
    const newRefresh =
      typeof data?.refreshToken === 'string' && data.refreshToken ? data.refreshToken : null;
    if (!accessToken || !newRefresh) {
      return applyRateLimitIdentity(
        NextResponse.json({ message: 'Invalid refresh response' }, { status: 502 }),
        identity,
        req.headers,
      );
    }

    const response = NextResponse.json({ user: data?.user ?? null }, { status: 200 });
    return applyRateLimitIdentity(
      applyAuthCookies(response, {
        accessToken,
        refreshToken: newRefresh,
        headers: req.headers,
      }),
      identity,
      req.headers,
    );
  } catch (err: unknown) {
    logger.fromError('Token refresh route handler failed', err);
    return NextResponse.json({ message: 'Internal server error' }, { status: 500 });
  }
}
