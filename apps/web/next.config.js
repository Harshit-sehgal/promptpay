/** @type {import('@sentry/nextjs').SentryBuildOptions} */
const { withSentryConfig } = require('@sentry/nextjs');
const path = require('path');

// The workspace keeps the shared development environment at the repository
// root, while Next resolves its own env files from apps/web. Load the root
// values before route handlers are evaluated so the local BFF uses the same
// JWT/API settings as the API started from the workspace. Explicit process
// values and app-local overrides remain authoritative.
if (process.env.NODE_ENV !== 'production' && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(path.join(__dirname, '../../.env'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

const { buildCsp } = require('./src/lib/csp.js');

/**
 * Security headers applied to every response (both page and API routes).
 *
 * CSP notes:
 *  - script-src / style-src keep 'unsafe-inline'. Next.js injects inline
 *    bootstrap / Flight / React-refresh scripts that are NOT stamped with a
 *    nonce, so a nonce-only policy would block hydration (the page renders
 *    SSR HTML but is never interactive). A per-request nonce was tried and
 *    explicitly broke client-side hydration.
 *  - 'unsafe-eval' is added only in development (required for React Fast
 *    Refresh / HMR). Production CSP keeps it out.
 *  - frame-src 'self' https://accounts.google.com allows the Google Identity
 *    Services account-picker popup.
 *  - connect-src allows the Sentry ingest endpoint.
 */
function securityHeaders() {
  return [
    {
      key: 'Content-Security-Policy',
      value: buildCsp(),
    },
    {
      key: 'X-Content-Type-Options',
      value: 'nosniff',
    },
    {
      key: 'Referrer-Policy',
      value: 'strict-origin-when-cross-origin',
    },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=()',
    },
    {
      key: 'Strict-Transport-Security',
      value: 'max-age=63072000; includeSubDomains',
    },
    {
      key: 'X-Frame-Options',
      value: 'DENY',
    },
  ];
}

/**
 * Bundler note: `package.json` builds with `next build --webpack`.
 *
 * Next 16 defaults `next build` to Turbopack, and under Vercel's build the
 * Turbopack path does not emit `.next/next-server.js.nft.json`. Vercel's
 * `onBuildComplete` hook reads that file, so the build fails after reporting
 * "Compiled successfully". Deploys appeared healthy only while the restored
 * build cache still carried the file from an older build — the first full
 * rebuild (2.2s incremental → 19.9s cold) broke every deployment after it.
 * `dev` already runs on webpack for the Sentry webpack options below.
 */
const nextConfig = {
  transpilePackages: ['@ateva/ui', '@ateva/shared', '@ateva/config'],

  // Keep the framework's development badge out of visual QA captures. It is
  // useful while debugging Next itself, but it reads as an Ateva control in
  // the local product preview and is never part of the shipped UI.
  devIndicators: false,

  /**
   * Next writes its own `AGENTS.md` and `CLAUDE.md` into this app on every
   * `next dev` run. This repo already has an authoritative root `AGENTS.md`
   * that `CLAUDE.md` points every agent at, so a generated second copy inside
   * `apps/web` is worse than nothing: it is untracked, it silently reappears,
   * and an agent that opens the nearest file gets Next's boilerplate instead
   * of the repo's actual operating rules and audit trail.
   */
  agentRules: false,
  // Vercel's Next 16 adapter expects the normal build output. Keeping
  // standalone for container builds is useful, but enabling it on Vercel
  // makes the adapter look for the NFT manifest that Next 16.3 no longer
  // emits when the adapter is active.
  output: process.env.VERCEL ? undefined : 'standalone',
  typedRoutes: true,
  crossOrigin: 'anonymous',
  experimental: { sri: { algorithm: 'sha384' } },
  outputFileTracingRoot: path.join(__dirname, '../../'),

  async headers() {
    // Apply to all app routes except Next.js internal assets.
    return [
      {
        source: '/((?!_next).*)',
        headers: securityHeaders(),
      },
    ];
  },

  async redirects() {
    const rules = [
      {
        source: '/apply',
        destination: '/auth/signup?role=developer',
        permanent: false,
      },
    ];
    // The public site now runs on Cloudflare. The Vercel copy stays up only for
    // `/api/*`, which installed CLIs and extensions still call; its pages would
    // otherwise be a second public site whose waitlist has no bot-check key.
    // Temporary (307) because the address changes again when the domain lands.
    // Production only, so Vercel PR previews still show the PR.
    if (process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production') {
      const origin = (
        process.env.ATEVA_PUBLIC_SITE_ORIGIN || 'https://ateva-web.pricedapp.workers.dev'
      ).replace(/\/+$/, '');
      rules.push(
        { source: '/', destination: `${origin}/`, permanent: false },
        { source: '/:path((?!api(?:/|$)).+)', destination: `${origin}/:path`, permanent: false },
      );
    }
    return rules;
  },
};

// Cloudflare Workers builds (`pnpm cf:build`) skip Sentry's server-side
// wrapping: @sentry/node does not load in workerd, and every wrapped route then
// fails with a 500. Browser Sentry still runs; server errors go to Workers
// Observability logs instead.
const cloudflareBuild = process.env.ATEVA_DEPLOY_TARGET === 'cloudflare';

// Wrap with Sentry config — only active when SENTRY_DSN is set (no-op otherwise)
module.exports = withSentryConfig(nextConfig, {
  autoInstrumentServerFunctions: !cloudflareBuild,
  autoInstrumentMiddleware: !cloudflareBuild,
  autoInstrumentAppDirectory: !cloudflareBuild,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  // Source maps are uploaded only when an auth token is provided (CI/CD builds)
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  widenClientUpload: true,
  // Disable tunnel in favor of direct browser→Sentry transport (simpler CSP)
  tunnelRoute: undefined,
  // Hide source maps from non-Sentry endpoints
  hideSourceMaps: true,
  webpack: {
    automaticVercelMonitors: true,
  },
});
