import { describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';

import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { HealthController } from './health.controller';

function databaseProbePrisma(result: 'ok' | 'error') {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw:
      result === 'ok'
        ? vi.fn().mockResolvedValue([{ '?column?': 1 }])
        : vi.fn().mockRejectedValue(new Error('down')),
  };
  return {
    tx,
    $transaction: vi.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
}

describe('HealthController route security', () => {
  it('keeps the liveness endpoint unguarded for infrastructure probes', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, HealthController.prototype.check);
    expect(guards).toBeUndefined();
  });

  it('guards operational metrics behind admin JWT roles', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, HealthController.prototype.metrics);
    const roles = Reflect.getMetadata(ROLES_KEY, HealthController.prototype.metrics);

    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
    expect(roles).toEqual(['admin', 'super_admin']);
  });
});

describe('HealthController wait launch mode (A-089)', () => {
  const redisOk = { check: vi.fn().mockResolvedValue('connected') };
  const config = { get: vi.fn((_key: string, fallback?: unknown) => fallback) };

  function controllerWith(runtimeConfig: { getWaitLaunchMode: () => Promise<string> }) {
    return new HealthController(
      databaseProbePrisma('ok') as never,
      redisOk as never,
      runtimeConfig as never,
      config as never,
    );
  }

  it('publishes the launch mode so clients can state settlement status honestly', async () => {
    const controller = controllerWith({
      getWaitLaunchMode: vi.fn().mockResolvedValue('telemetry_only'),
    });

    await expect(controller.check()).resolves.toMatchObject({
      status: 'ok',
      waitLaunchMode: 'telemetry_only',
    });
  });

  it('reports earnings_enabled when settlement is genuinely live', async () => {
    const controller = controllerWith({
      getWaitLaunchMode: vi.fn().mockResolvedValue('earnings_enabled'),
    });

    await expect(controller.check()).resolves.toMatchObject({
      waitLaunchMode: 'earnings_enabled',
    });
  });

  it('degrades to "unknown" rather than failing the liveness probe', async () => {
    // A runtime-config outage must not turn the liveness probe red — an
    // infrastructure probe failing would take the deployment out of rotation
    // over a non-critical disclosure field.
    const controller = controllerWith({
      getWaitLaunchMode: vi.fn().mockRejectedValue(new Error('settings unavailable')),
    });

    await expect(controller.check()).resolves.toMatchObject({
      status: 'ok',
      waitLaunchMode: 'unknown',
    });
  });

  it('never reports earnings_enabled when the mode cannot be resolved', async () => {
    // Fail-closed: the disclosure banner keys off this value, so an unreadable
    // config must never let the product claim it pays people.
    const controller = controllerWith({
      getWaitLaunchMode: vi.fn().mockRejectedValue(new Error('boom')),
    });

    const result = (await controller.check()) as { waitLaunchMode: string };
    expect(result.waitLaunchMode).not.toBe('earnings_enabled');
  });
});

describe('HealthController deposit rail (W1.2)', () => {
  const redisOk = { check: vi.fn().mockResolvedValue('connected') };
  const config = { get: vi.fn((_key: string, fallback?: unknown) => fallback) };

  function controllerWith(
    runtimeConfig: {
      getWaitLaunchMode: () => Promise<string>;
      isDepositsEnabled: () => Promise<boolean>;
    },
    depositProcessors: {
      resolve: () => { name: string; isEnabled: () => boolean } | null;
    },
  ) {
    return new HealthController(
      databaseProbePrisma('ok') as never,
      redisOk as never,
      runtimeConfig as never,
      config as never,
      depositProcessors as never,
    );
  }

  it('reports the rail ready when the switch is on and the processor is configured', async () => {
    const controller = controllerWith(
      {
        getWaitLaunchMode: vi.fn().mockResolvedValue('paused'),
        isDepositsEnabled: vi.fn().mockResolvedValue(true),
      },
      {
        resolve: () => ({ name: 'dodo', isEnabled: () => true }),
      },
    );

    await expect(controller.check()).resolves.toMatchObject({
      deposits: { enabled: true, processor: 'dodo', ready: true },
    });
  });

  it('reports not-ready when the processor is unconfigured or unset', async () => {
    const controller = controllerWith(
      {
        getWaitLaunchMode: vi.fn().mockResolvedValue('paused'),
        isDepositsEnabled: vi.fn().mockResolvedValue(true),
      },
      { resolve: () => null },
    );

    await expect(controller.check()).resolves.toMatchObject({
      deposits: { enabled: true, processor: null, ready: false },
    });
  });

  it('fails closed to not-ready when the switch cannot be read', async () => {
    const controller = controllerWith(
      {
        getWaitLaunchMode: vi.fn().mockResolvedValue('paused'),
        isDepositsEnabled: vi.fn().mockRejectedValue(new Error('settings unavailable')),
      },
      {
        resolve: () => ({ name: 'dodo', isEnabled: () => true }),
      },
    );

    // A runtime-config outage must never let the probe claim deposits work.
    await expect(controller.check()).resolves.toMatchObject({
      status: 'ok',
      deposits: { enabled: false, processor: null, ready: false },
    });
  });
});

describe('HealthController metrics endpoint', () => {
  function metricsPrisma() {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    };
    const prisma = {
      tx,
      $transaction: vi.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
      payoutRequest: { count: vi.fn().mockResolvedValue(3) },
      fraudFlag: { count: vi.fn().mockResolvedValue(1) },
      user: { count: vi.fn().mockResolvedValue(42) },
      emailQueue: { count: vi.fn().mockResolvedValue(5) },
      webhookEvent: {
        count: vi.fn().mockResolvedValue(2),
        findFirst: vi.fn().mockResolvedValue({
          createdAt: new Date(Date.now() - 120_000), // 2 minutes ago
        }),
      },
      adImpression: { count: vi.fn().mockResolvedValue(7) },
      waitStateEvent: {
        count: vi.fn().mockResolvedValue(100),
        groupBy: vi.fn().mockResolvedValue([]),
      },
      payoutTransaction: {
        groupBy: vi.fn().mockResolvedValue([{ provider: 'manual', _count: { id: 2 } }]),
      },
      $queryRaw: vi.fn().mockResolvedValue([
        {
          currency: 'USD',
          netAdvertiserSpendMinor: 1000n,
          netEarningsMinor: 600n,
          netPlatformFeeMinor: 300n,
          netReserveMinor: 100n,
          discrepancyMinor: 0n,
        },
      ]),
    };
    return prisma;
  }

  it('returns email queue depth, webhook lag, overspend attempts, and wait-detection quality', async () => {
    const prisma = metricsPrisma();
    // Mock wait-detection counts: 100 total, 5 flagged, 10 low-confidence
    prisma.waitStateEvent.count = vi
      .fn()
      .mockResolvedValueOnce(100) // totalWaitStates
      .mockResolvedValueOnce(5) // flaggedFalsePositives
      .mockResolvedValueOnce(10); // lowConfidenceBlocked
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    const res = await controller.metrics();

    expect(res.queues).toBeDefined();
    expect((res.queues as Record<string, unknown>).emailQueueDepth).toBe(5);
    expect((res.queues as Record<string, unknown>).webhookStalled).toBe(2);
    expect((res.queues as Record<string, unknown>).webhookLagSeconds).toBeGreaterThanOrEqual(119);

    expect(res.financial).toBeDefined();
    expect((res.financial as Record<string, unknown>).overspendAttempts).toBe(7);

    expect(res.waitDetection).toBeDefined();
    const wait = res.waitDetection as Record<string, number>;
    // highConfidenceTotal = 100 - 10 = 90
    // highConfidenceTruePositives = 90 - 5 = 85
    // precision = 85 / 90 ≈ 0.944...
    expect(wait.precision).toBeGreaterThanOrEqual(0.9);
    // falsePositiveRate = 5 / 90 ≈ 0.0556 (measured on the high-confidence population)
    expect(wait.falsePositiveRate).toBeCloseTo(5 / 90, 10);
    expect(wait.totalWaitStates).toBe(100);
    expect(wait.flaggedFalsePositives).toBe(5);
    expect(wait.lowConfidenceBlocked).toBe(10);

    expect(res.ledgerDiscrepancies).toBeDefined();
    const ledgerDiscrepancies = res.ledgerDiscrepancies as {
      discrepancies: Array<Record<string, unknown>>;
      hasDiscrepancy: boolean;
    };
    expect(ledgerDiscrepancies.discrepancies).toHaveLength(1);
    expect(ledgerDiscrepancies.discrepancies[0].currency).toBe('USD');
    expect(ledgerDiscrepancies.discrepancies[0].discrepancyMinor).toBe('0');
    expect(ledgerDiscrepancies.hasDiscrepancy).toBe(false);

    expect(res.providerFailures).toBeDefined();
    expect(res.providerFailures).toEqual({ byProvider: { manual: 2 }, total: 2 });
  });

  it('returns zero webhook lag when no pending events exist', async () => {
    const prisma = metricsPrisma();
    prisma.webhookEvent.findFirst.mockResolvedValue(null);
    prisma.waitStateEvent.count = vi
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    const res = await controller.metrics();

    expect((res.queues as Record<string, unknown>).webhookLagSeconds).toBe(0);
    const wait = res.waitDetection as Record<string, number>;
    // No wait states → precision defaults to 1, falsePositiveRate to 0
    expect(wait.precision).toBe(1);
    expect(wait.falsePositiveRate).toBe(0);
  });

  it('returns a structured error when ledger discrepancy computation fails', async () => {
    const prisma = metricsPrisma();
    prisma.$queryRaw.mockRejectedValue(new Error('ledger query failed'));
    // Wait-detection counts: 0 total, 0 flagged, 0 low-confidence
    prisma.waitStateEvent.count = vi
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    const res = await controller.metrics();

    expect(res.ledgerDiscrepancies).toEqual({ error: 'computation_failed' });
    expect(res.providerFailures).toEqual({ byProvider: { manual: 2 }, total: 2 });
  });

  it('returns a structured error when provider failure computation fails', async () => {
    const prisma = metricsPrisma();
    prisma.payoutTransaction.groupBy.mockRejectedValue(new Error('provider query failed'));
    // Wait-detection counts: 0 total, 0 flagged, 0 low-confidence
    prisma.waitStateEvent.count = vi
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    const res = await controller.metrics();

    expect(res.providerFailures).toEqual({ error: 'computation_failed' });
    expect(res.ledgerDiscrepancies).toBeDefined();
  });

  it('uses confirmed reversals (not refunds) and accounts for referral_bonus in ledger discrepancy SQL', async () => {
    const prisma = metricsPrisma();
    prisma.waitStateEvent.count = vi
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    await controller.metrics();

    const queryCall = prisma.$queryRaw.mock.calls[0]?.[0];
    const sqlText = Array.isArray(queryCall) ? queryCall.join(' ') : String(queryCall);
    expect(sqlText).not.toContain("'refund'");
    expect(sqlText).toContain('referral_bonus');
    expect(sqlText).toContain('rb.amount');
  });
});

describe('HealthController readiness (A-042)', () => {
  it('returns ok when DB and Redis are healthy', async () => {
    const prisma = databaseProbePrisma('ok');
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    const res = await controller.ready();
    expect(res.status).toBe('ok');
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 2000,
      timeout: 2500,
    });
    expect(prisma.tx.$executeRaw).toHaveBeenCalled();
  });

  it('throws 503 when the database is unreachable', async () => {
    const prisma = databaseProbePrisma('error');
    const redis = { check: vi.fn().mockResolvedValue({ status: 'connected' }) };
    const controller = new HealthController(prisma as never, redis as never);

    await expect(controller.ready()).rejects.toBeInstanceOf(HttpException);
    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });

  it('throws 503 when Redis is down', async () => {
    const prisma = databaseProbePrisma('ok');
    const redis = { check: vi.fn().mockResolvedValue({ status: 'error' }) };
    const controller = new HealthController(prisma as never, redis as never);

    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });
});

/**
 * `/health/migrations` is not a probe — it is an ops endpoint that the
 * post-deploy canary curls unauthenticated. It sits on a controller marked
 * `@SkipThrottle()` (correct for `/health` and `/health/ready`: a 429 on a
 * liveness probe gets the container killed), which left it doing an
 * `fs.readdir` plus a database query per request with no limit at all, and
 * publishing migration NAMES to anyone who asked.
 */
describe('HealthController /health/migrations exposure', () => {
  // @nestjs/throttler v6 suffixes the metadata key with the throttler NAME and
  // stores a scalar, not an object: `Reflect.defineMetadata(THROTTLER_SKIP + key, ...)`.
  // Read from the decorator source rather than assumed — the obvious guess
  // ('THROTTLER:SKIP' holding `{ default: false }`) reads back undefined and
  // would have made these assertions silently vacuous.
  const SKIP_DEFAULT = 'THROTTLER:SKIPdefault';
  const LIMIT_DEFAULT = 'THROTTLER:LIMITdefault';

  it('does not publish migration names, only the boolean and the count', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ migration_name: '20260101_init' }]),
    };
    const controller = new HealthController(
      prisma as never,
      { check: vi.fn() } as never,
      { getWaitLaunchMode: vi.fn() } as never,
    );

    const result = await controller.migrations();

    // The canary reads exactly these two fields — and nothing else may leak.
    expect(Object.keys(result).sort()).toEqual(['pendingCount', 'upToDate']);
    expect(result).not.toHaveProperty('pending');
    expect(typeof result.upToDate).toBe('boolean');
    expect(typeof result.pendingCount).toBe('number');
  });

  it('is exempt from the controller-wide throttle skip, and carries a real limit', () => {
    const handler = HealthController.prototype.migrations;

    // `@SkipThrottle({ default: false })` — re-enables the default throttler
    // for this route only. `{ default: true }` (or no metadata, inheriting the
    // class-level skip) would restore the unmetered endpoint.
    expect(Reflect.getMetadata(SKIP_DEFAULT, handler)).toBe(false);

    const limit = Reflect.getMetadata(LIMIT_DEFAULT, handler);
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(60);
  });

  it('leaves the liveness and readiness probes unthrottled', () => {
    // Deliberate asymmetry: these two MUST NOT be throttled. Kubernetes/Docker
    // treat a 429 as a failed probe and restart the container.
    for (const probe of [HealthController.prototype.check, HealthController.prototype.ready]) {
      expect(Reflect.getMetadata(SKIP_DEFAULT, probe)).toBeUndefined();
    }
  });
});
