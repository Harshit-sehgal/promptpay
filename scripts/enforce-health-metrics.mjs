#!/usr/bin/env node
/**
 * CI health-metrics enforcement script.
 *
 * Creates an ephemeral admin user + session in the test database, signs an
 * RS256 access token, fetches /health/metrics, and fails the build if any
 * ledger discrepancy or provider failure is detected.
 *
 * Usage (from repo root, with API deps available):
 *   pnpm --filter ateva-api exec node scripts/enforce-health-metrics.mjs
 *
 * Required env:
 *   DATABASE_URL - Postgres connection string
 *   JWT_PRIVATE_KEY - PEM-encoded RS256 private key
 *   JWT_PUBLIC_KEY - PEM-encoded RS256 public key (optional, derived if omitted)
 *   API_BASE_URL - defaults to http://localhost:4002
 */

import { createPublicKey, createHash, randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { createRequire } from 'module';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Anchor bare-specifier resolution to the API package so this script works
// regardless of the cwd it is launched from (pnpm exec / CI / local). pnpm does
// not hoist @nestjs/jwt's `jsonwebtoken` or the workspace @ateva/db into the
// repo root node_modules, so resolving from the script's own location would fail.
const apiRequire = createRequire(join(__dirname, '..', 'apps', 'api', 'package.json'));
// `jsonwebtoken` is a transitive dep of @nestjs/jwt (not a direct api dep), so
// resolve it through @nestjs/jwt's own node_modules. @ateva/db is a direct
// workspace dep of the api, so it resolves directly.
const jwtPkgPath = apiRequire.resolve('@nestjs/jwt/package.json');
const jwtRequire = createRequire(jwtPkgPath);
const jwt = jwtRequire('jsonwebtoken');
const { PrismaClient, createPrismaAdapter } = apiRequire('@ateva/db');

const API_BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:4002';
const CI_ADMIN_EMAIL = 'ci-admin@example.com';

/**
 * Derive the JWT `kid` exactly as the API does (sha256 of the PEM public key,
 * first 16 hex chars, input trimmed). The verification strategy is kid-aware,
 * so the CI admin token must carry the same kid the JwtModule would stamp on a
 * real access token. Prefer the configured JWT_PUBLIC_KEY (the exact source the
 * API signs/verifies against) and fall back to deriving the public key from the
 * private key when JWT_PUBLIC_KEY is not supplied.
 */
function deriveKid(privateKeyPem) {
  const pubPem =
    process.env.JWT_PUBLIC_KEY?.replace(/\\n/g, '\n') ||
    createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' });
  return createHash('sha256').update(pubPem.trim()).digest('hex').slice(0, 16);
}

function exit(message, code = 1) {
  console.error(message);
  process.exit(code);
}

async function main() {
  // A-088 guard. Below, this script creates a `role: 'admin'` user with NO
  // passwordHash so CI can mint a token for the admin health routes. That is
  // safe in an ephemeral CI database and unacceptable anywhere else — a
  // passwordless administrator is a standing privilege-escalation primitive.
  // Refuse to run against a production database at all; use
  // `scripts/bootstrap-admin.mjs` to create a real administrator.
  if (process.env.NODE_ENV === 'production') {
    exit(
      'enforce-health-metrics creates a passwordless CI admin and must never run with ' +
        'NODE_ENV=production. Use scripts/bootstrap-admin.mjs to create a real administrator.',
    );
  }

  const privateKey = process.env.JWT_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!privateKey) {
    exit('JWT_PRIVATE_KEY is required to sign the CI admin token');
  }

  // Prisma 7 requires a driver adapter (the old `datasources` constructor
  // option was removed). createPrismaAdapter maps DATABASE_URL onto a pg Pool.
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    exit('DATABASE_URL is required');
  }
  const prisma = new PrismaClient({ adapter: createPrismaAdapter(databaseUrl) });

  try {
    // Upsert an admin user for CI health checks.
    let user = await prisma.user.findUnique({ where: { email: CI_ADMIN_EMAIL } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          email: CI_ADMIN_EMAIL,
          name: 'CI Admin',
          role: 'admin',
          status: 'active',
          emailVerified: true,
        },
      });
    }

    if (user.role !== 'admin' && user.role !== 'super_admin') {
      exit(`CI admin user exists but has role ${user.role}, not admin/super_admin`);
    }

    // Create a session row so the JWT strategy accepts the token.
    const sessionId = randomUUID();
    const tokenFamily = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 5 * 60 * 1000); // 5 minutes

    await prisma.session.create({
      data: {
        id: sessionId,
        userId: user.id,
        tokenHash: randomUUID(),
        tokenFamily,
        revoked: false,
        expiresAt,
      },
    });

    // Sign an access token matching the API's JWT strategy expectations.
    // The kid is required: the JwtStrategy resolves the verification key from
    // the token's kid header (supports zero-downtime key rotation).
    const token = jwt.sign(
      {
        sub: user.id,
        role: user.role,
        jti: sessionId,
        // Match the real access-token audience shape: passport-jwt verifies
        // against JWT_AUDIENCE ('ateva-client'); the strategy's validate()
        // additionally requires the 'access' audience.
        aud: ['ateva-client', 'access'],
        iss: 'ateva',
      },
      privateKey,
      { algorithm: 'RS256', expiresIn: '5m', keyid: deriveKid(privateKey) },
    );

    const res = await fetch(`${API_BASE_URL}/api/v1/health/metrics`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      const text = await res.text();
      exit(`Health metrics request failed: HTTP ${res.status} ${text}`);
    }

    const data = await res.json();

    // Fail closed on ledger discrepancies or missing metrics shape.
    if (
      typeof data.ledgerDiscrepancies?.hasDiscrepancy !== 'boolean' ||
      data.ledgerDiscrepancies.hasDiscrepancy === true
    ) {
      exit(
        `Ledger discrepancy check failed: ${JSON.stringify(data.ledgerDiscrepancies)}`,
      );
    }

    // Fail closed on provider failures or missing count.
    if (typeof data.providerFailures?.total !== 'number' || data.providerFailures.total > 0) {
      exit(
        `Provider failures check failed: ${JSON.stringify(data.providerFailures)}`,
      );
    }

    console.log('Health metrics passed:', JSON.stringify({
      hasDiscrepancy: data.ledgerDiscrepancies?.hasDiscrepancy,
      providerFailuresTotal: data.providerFailures?.total,
    }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => exit(err instanceof Error ? err.message : err));
