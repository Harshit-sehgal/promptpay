import { createHmac, randomUUID } from 'crypto';
import { NextResponse } from 'next/server';

/**
 * Cookie names for the httpOnly auth flow.
 *
 * WHY httpOnly:
 *   The previous design stored both access (15m) and refresh (30d) tokens in
 *   `localStorage`. Any XSS could `localStorage.getItem('refreshToken')` and
 *   exfiltrate a long-lived session for 30 days. By moving both tokens into
 *   HttpOnly cookies set by the server-side Route Handlers, the browser
 *   JavaScript runtime cannot read them at all — even a successful XSS
 *   yields only the ability to make same-origin requests, which it could do
 *   anyway via `fetch`. The auth flow that's actually exploitable by XSS
 *   shrinks to "the XSS can act as the logged-in user" — which is the same
 *   threat surface as a CSRF, not a 30-day secret theft.
 *
 * Cookie name `access_token` — verified by `proxy.ts` to gate protected
 * routes (replaces the legacy non-httpOnly `session` cookie).
 */
// Bare cookie names. The `__Host-` prefix is added at write time by
// `cookieName()` only when the connection is Secure (HTTPS). Keeping the base
// names bare here avoids the previous double-prefix bug
// (`__Host-__Host-access_token`) and the dev breakage where a `__Host-` cookie
// was written without the `Secure` flag (which browsers reject).
export const COOKIE_ACCESS = 'access_token';
export const COOKIE_REFRESH = 'refresh_token';
const DEFAULT_API_BASE_URL = 'http://localhost:4002/api/v1';
const CLIENT_ID_COOKIE = 'wl_client_id';

export interface RateLimitIdentity {
  headers: Record<string, string>;
  clientId: string;
  isNew: boolean;
}

/**
 * Stable browser identity for BFF-originated rate limits. The API accepts it
 * only with an HMAC produced by this server. A separate keyed network digest
 * keeps cookie deletion from bypassing the global route throttle without ever
 * forwarding a raw client IP to the API.
 */
export function rateLimitIdentity(req: {
  cookies: { get(name: string): { value?: string } | undefined };
  headers: Headers;
}): RateLimitIdentity {
  const existing =
    req.cookies.get(`__Host-${CLIENT_ID_COOKIE}`)?.value ??
    req.cookies.get(CLIENT_ID_COOKIE)?.value;
  const validExisting = existing && /^[0-9a-f-]{36}$/i.test(existing) ? existing : undefined;
  const clientId = validExisting ?? randomUUID();
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET is required to sign BFF client identity headers');
  }
  const hops = Math.min(3, Math.max(1, Number(process.env.BFF_TRUST_PROXY_HOPS ?? 1)));
  const forwarded = (req.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  // On Cloudflare Workers the edge sets cf-connecting-ip and drops any client
  // copy. Opt-in only: elsewhere a client could send the header itself.
  const cfIp =
    process.env.BFF_CLIENT_IP_SOURCE === 'cf-connecting-ip'
      ? req.headers.get('cf-connecting-ip')?.trim()
      : undefined;
  const networkSource = cfIp || (forwarded[Math.max(0, forwarded.length - hops)] ?? 'unknown');
  const networkHash = createHmac('sha256', secret)
    .update(`ateva-bff-network-v1:${networkSource}`)
    .digest('hex');
  const signature = createHmac('sha256', secret)
    .update(`ateva-bff-client-v2:${clientId}:${networkHash}`)
    .digest('hex');
  return {
    clientId,
    isNew: !validExisting,
    headers: {
      'x-ateva-client-id': clientId,
      'x-ateva-client-network': networkHash,
      'x-ateva-client-signature': `v2.${signature}`,
    },
  };
}

export function applyRateLimitIdentity(
  response: NextResponse,
  identity: RateLimitIdentity,
  headers: Headers,
): NextResponse {
  if (!identity.isNew) return response;
  response.cookies.set(`__Host-${CLIENT_ID_COOKIE}`, identity.clientId, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: 365 * 24 * 60 * 60,
  });
  // Plain HTTP development cannot store __Host- cookies. Keep a host-only
  // HttpOnly fallback solely for that environment.
  if (!isSecure(headers)) {
    response.cookies.set(CLIENT_ID_COOKIE, identity.clientId, {
      httpOnly: true,
      secure: false,
      sameSite: 'strict',
      path: '/',
      maxAge: 365 * 24 * 60 * 60,
    });
  }
  return response;
}

/**
 * Cookie name actually written to the browser. When the connection is Secure
 * we use the `__Host-` prefix, which the browser only accepts when the cookie
 * is also `Secure`, `Path=/`, and has no `Domain` — a strong, host-bound
 * guarantee that prevents subdomain cookie injection / fixation. On plain-HTTP
 * dev (non-Secure) we fall back to the bare name because the browser rejects
 * `__Host-` cookies without the Secure flag.
 */
function cookieName(base: string, secure: boolean): string {
  return secure ? `__Host-${base}` : base;
}

/**
 * Read an auth cookie regardless of whether it was set with the `__Host-`
 * prefix (production/HTTPS), the bare name (dev/HTTP), or the legacy
 * double-prefixed name produced by the older buggy code
 * (`__Host-__Host-access_token`). Tries the prefixed name first, then the bare
 * name, then the legacy double-prefixed name, so callers don't need to know
 * the connection security context and in-flight sessions survive the rollout.
 */
export function readAuthCookie(
  req: { cookies: { get(name: string): { value?: string } | undefined } },
  base: string,
  secure?: boolean,
): string | undefined {
  // Always prefer the host-bound, Secure-only `__Host-` cookie. A sibling
  // subdomain cannot set a `__Host-` cookie (no `Domain` attribute is
  // permitted), so this is the trusted source in production.
  const prefixed = req.cookies.get(`__Host-${base}`)?.value;
  if (prefixed) return prefixed;

  // Legacy double-prefixed form from older buggy code — accepted during the
  // rollout window; clearAuthCookies removes it on next login/logout.
  const legacy = req.cookies.get(`__Host-__Host-${base}`)?.value;
  if (legacy) return legacy;

  // The bare name is ONLY valid over a non-secure (dev/HTTP) connection,
  // because `__Host-` cookies cannot be set without the Secure flag. In
  // production we must NOT fall back to the bare name: a sibling subdomain
  // can set `access_token` with `Domain=.example.com` and forge a session.
  // Only accept the bare name when the connection is not known to be Secure
  // (`secure !== true`): i.e. when `secure` is false OR unspecified. This matches
  // the proxy's inline cookie read and keeps production (`secure === true`)
  // from ever trusting the forgeable bare name.
  if (secure !== true) {
    return req.cookies.get(base)?.value;
  }
  return undefined;
}

/**
 * JWT access token TTL — must match JWT_ACCESS_TTL on the API (15m default).
 * Used for the access_token cookie's Max-Age. The proxy tolerates the
 * token being expired at route guard time because 30d refresh is the
 * authoritative session lifetime.
 */
const ACCESS_COOKIE_MAX_AGE_SECONDS = 60 * 60; // 1h upper bound — actual token expires in 15m, but cookie can outlive

/**
 * Refresh cookie Max-Age — 30 days, matching JWT_REFRESH_TTL on the API.
 * This is the upper bound of an unstolen session.
 */
const REFRESH_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

/**
 * Are we running over HTTPS? In production the Next.js proxy terminates TLS,
 * so we trust X-Forwarded-Proto to mark cookies Secure. In dev (http://
 * localhost) we keep them non-Secure so the browser actually accepts them
 * for the dev host.
 *
 * Decision order:
 *   1. COOKIE_SECURE='true' → force Secure. COOKIE_SECURE='false' forces
 *      non-Secure in every environment — the operator escape hatch for
 *      staging/CI hosts that run NODE_ENV=production over plain HTTP (real
 *      HTTPS deploys must never set it; the deploy preflight rejects the
 *      combination).
 *   2. NODE_ENV=production → always Secure (canonical deploy path).
 *   3. X-Forwarded-Proto header (if present) → Secure if it contains 'https'.
 *      This is the correct signal when a reverse proxy/LB terminates TLS
 *      and the Node process itself sees only HTTP. Reading the actual Host
 *      header is unreliable because HTTP staging backends with non-localhost
 *      hostnames (e.g. `staging.example.com`) would otherwise be flagged
 *      as HTTPS and have the browser silently drop Secure cookies.
 *   4. Localhost / 127.* hosts → NOT Secure (browser will reject on plain
 *      HTTP localhost even when Secure is set).
 *   5. Fallback: assume non-HTTPS (Safe default — DOESN'T expose auth cookies
 *      to the wrong protocol; if the deploy is HTTPS the proxy will set
 *      X-Forwarded-Proto upstream).
 */
export function isSecure(headers: Headers): boolean {
  // Decision order:
  //   1. `COOKIE_SECURE=true` → force Secure. `COOKIE_SECURE=false` forces
  //      non-Secure in every environment (operator escape hatch for plain-HTTP
  //      staging/CI hosts; the deploy preflight still rejects it for real
  //      deployments).
  //   2. `NODE_ENV=production` → assume HTTPS by default (the canonical deploy
  //      path). If a production deploy runs over HTTP without setting
  //      X-Forwarded-Proto, the cookie is marked Secure and the browser drops
  //      it — a visible login failure that's debuggable, vs. an insecure
  //      cookie slipping through.
  //   3. X-Forwarded-Proto header (if present) → Secure if it contains 'https'.
  //      This is the correct signal when a reverse proxy/LB terminates TLS
  //      and the Node process itself sees only HTTP. Reading the actual Host
  //      header is unreliable because HTTP staging backends with non-localhost
  //      hostnames (e.g. `staging.example.com`) would otherwise be flagged
  //      as HTTPS and have the browser silently drop Secure cookies.
  //   4. Localhost / 127.* hosts → NOT Secure (browser will reject Secure on
  //      plain HTTP localhost even when Secure is set).
  //   5. Fallback: assume non-HTTPS (Safe default — DOESN'T expose auth cookies
  //      to the wrong protocol; if the deploy is HTTPS the proxy will set
  //      X-Forwarded-Proto upstream).
  // `COOKIE_SECURE=true` always forces Secure cookies.
  if (process.env.COOKIE_SECURE === 'true') return true;
  // `COOKIE_SECURE=false` is an explicit operator override that wins in every
  // environment (including NODE_ENV=production, where it emits a warning). The
  // deploy-time preflight (scripts/verify-deploy-env.mjs, web-env.ts) rejects
  // the combination for real production deployments before traffic is served.
  if (process.env.COOKIE_SECURE === 'false') {
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[ateva] COOKIE_SECURE=false: issuing non-Secure auth cookies because NODE_ENV=production ' +
          'but the override is set. Only safe if the web is served over plain HTTP (e.g. an internal ' +
          'staging host or CI). For any internet-facing deploy, terminate TLS and remove this override.',
      );
    }
    return false;
  }
  if (process.env.NODE_ENV === 'production') return true;
  // Trust X-Forwarded-Proto above all else — a TLS-terminating proxy sets
  // this. Without this check, the prior Host-based heuristic would mark
  // HTTP staging backends as Secure-suitable and break login silently.
  const xfp = headers.get('x-forwarded-proto');
  if (xfp) return xfp.toLowerCase().split(',')[0].trim() === 'https';
  const host = headers.get('host') || '';
  if (!host) return false;
  // Localhost / 127.* are never Secure (browser denies Secure on plain
  // HTTP localhost).
  return !/(^|\.)localhost(:\d+)?$/.test(host) && !host.startsWith('127.');
}

/**
 * Strip `accessToken` and `refreshToken` fields from a JSON object, returning
 * a copy safe to send to the browser. Used by login/refresh Route Handlers
 * so the tokens never leak to client JavaScript (where they could be
 * exfiltrated by an XSS).
 */
export function stripAuthTokens<T extends Record<string, unknown>>(
  body: T,
): Omit<T, 'accessToken' | 'refreshToken'> {
  const { accessToken: _a, refreshToken: _r, ...rest } = body as Record<string, unknown>;
  return rest as Omit<T, 'accessToken' | 'refreshToken'>;
}

/**
 * Apply the auth cookies to a NextResponse. Used by every Route Handler
 * that created or rotated tokens (login / signup / google / refresh).
 *
 * Pass the request headers so isSecure can read X-Forwarded-Proto when a
 * reverse proxy terminates TLS.
 */
export function applyAuthCookies(
  response: NextResponse,
  args: { accessToken: string; refreshToken: string; headers: Headers },
): NextResponse {
  const secure = isSecure(args.headers);
  response.cookies.set(cookieName(COOKIE_ACCESS, secure), args.accessToken, {
    httpOnly: true,
    secure: secure,
    sameSite: 'strict',
    path: '/',
    maxAge: ACCESS_COOKIE_MAX_AGE_SECONDS,
  });
  response.cookies.set(cookieName(COOKIE_REFRESH, secure), args.refreshToken, {
    httpOnly: true,
    secure: secure,
    sameSite: 'strict',
    path: '/',
    maxAge: REFRESH_COOKIE_MAX_AGE_SECONDS,
  });
  return response;
}

/**
 * Clear the auth cookies on a Response. Used by logout and on refresh failure
 * so a stale cookie can't impersonate the user after a server-side revocation.
 */
export function clearAuthCookies(response: NextResponse, headers: Headers): NextResponse {
  const secure = isSecure(headers);
  // Clear every known spelling of the auth cookies so a stale/legacy cookie
  // (including the buggy `__Host-__Host-` double-prefixed form or the dev
  // `__Host-access_token` form) cannot keep impersonating the user after a
  // server-side revocation.
  for (const name of [
    cookieName(COOKIE_ACCESS, true),
    cookieName(COOKIE_ACCESS, false),
    `__Host-__Host-${COOKIE_ACCESS}`,
    `__Host-${COOKIE_ACCESS}`,
    cookieName(COOKIE_REFRESH, true),
    cookieName(COOKIE_REFRESH, false),
    `__Host-__Host-${COOKIE_REFRESH}`,
    `__Host-${COOKIE_REFRESH}`,
  ]) {
    response.cookies.set(name, '', {
      httpOnly: true,
      secure: secure,
      sameSite: 'strict',
      path: '/',
      maxAge: 0,
    });
  }
  return response;
}

/**
 * Get the server-side upstream API base URL. Container deployments should use
 * API_INTERNAL_URL so BFF route handlers do not attempt to call the browser's
 * localhost/public endpoint from inside the web container.
 */
export function apiBaseUrl(): string {
  // Default `localhost:4002` matches the API's API_PORT default (4002).
  const rawUrl =
    process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || DEFAULT_API_BASE_URL;
  const url = new URL(rawUrl);
  const hostname = normalizeUrlHostname(url.hostname);
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  const isSingleLabelInternal = !hostname.includes('.');

  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && (isLoopback || isSingleLabelInternal)))
  ) {
    throw new Error(
      'Ateva web refuses to send credentials to an unsafe API endpoint. ' +
        'Use HTTPS, loopback HTTP, or a single-label internal service URL without credentials/query/hash.',
    );
  }

  // Trim by index rather than with `/\/+$/`. An anchored `+` restarts at every
  // position, so a URL ending in a long run of slashes costs quadratic time;
  // this value is derived from a request, so that run is attacker-chosen.
  const serialized = url.toString();
  let end = serialized.length;
  while (end > 0 && serialized.charCodeAt(end - 1) === 47 /* '/' */) end -= 1;
  return serialized.slice(0, end);
}

function normalizeUrlHostname(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}
