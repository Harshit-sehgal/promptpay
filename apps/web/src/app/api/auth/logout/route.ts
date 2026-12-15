import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';

import {
  apiBaseUrl,
  applyRateLimitIdentity,
  clearAuthCookies,
  COOKIE_ACCESS,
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

    // Forward the access token to the API's /auth/logout so it can revoke
    // the server-side session row. The API's `JwtStrategy` checks the session
    // row's `revoked` flag on every request — it is the sole server-side kill
    // switch (there is no JWT blacklist). If the access token has already
    // expired (401 or absent) and a refresh cookie is still present, fall back
    // to POST /auth/logout/refresh so the 30-day session row is still revoked
    // server-side. Network errors and 5xx responses leave cookies intact so the
    // user can retry rather than getting a false sense of security.
    const secure = isSecure(req.headers);
    const accessToken = readAuthCookie(req, COOKIE_ACCESS, secure);
    const refreshToken = readAuthCookie(req, COOKIE_REFRESH, secure);
    const identity = rateLimitIdentity(req);
    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      ...identity.headers,
    };

    let needsRefreshRevoke = !accessToken;
    if (accessToken) {
      const apiRes = await fetchApiJson(`${apiBaseUrl()}/auth/logout`, {
        method: 'POST',
        headers: {
          ...baseHeaders,
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!apiRes.ok && apiRes.status !== 401) {
        // The API failed to process the request (5xx, 400, etc.) but it's not
        // a definitive "token is dead" signal. Don't clear cookies — the user
        // should retry.
        return NextResponse.json(
          { message: 'Sign-out failed because of a server error. Try again.' },
          { status: upstreamStatus(apiRes.status) },
        );
      }

      if (apiRes.status === 401) {
        needsRefreshRevoke = true;
      }
    }

    if (needsRefreshRevoke && refreshToken) {
      const refreshRes = await fetchApiJson(`${apiBaseUrl()}/auth/logout/refresh`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ refreshToken }),
      });

      if (!refreshRes.ok && refreshRes.status !== 401) {
        return NextResponse.json(
          { message: 'Sign-out failed because of a server error. Try again.' },
          { status: upstreamStatus(refreshRes.status) },
        );
      }
    }

    // The API confirmed revocation (2xx) OR all present session tokens were
    // already dead (401). Clearing cookies is safe.
    return applyRateLimitIdentity(
      clearAuthCookies(NextResponse.json({ ok: true }, { status: 200 }), req.headers),
      identity,
      req.headers,
    );
  } catch (err: unknown) {
    logger.fromError('Logout route handler failed', err);
    return NextResponse.json({ message: 'Internal server error' }, { status: 500 });
  }
}
