import {
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';

import { Roles } from '../common/decorators';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { verifyMigrationsApplied } from '../config/migration-check';
import { PrismaService } from '../config/prisma.service';
import { MINIMUM_WAIT_CONFIDENCE, SIGNAL_WEIGHTS } from '../extension/extension.constants';
import { DepositProcessorService } from '../payout/deposit-processor';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { RedisHealthService } from './redis-health.service';

@ApiTags('Health')
@Controller('health')
@SkipThrottle()
export class HealthController {
  private static readonly DATABASE_PROBE_TIMEOUT_MS = 2_000;
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private prisma: PrismaService,
    private redis: RedisHealthService,
    private runtimeConfig: RuntimeConfigService,
    private config?: ConfigService,
    private depositProcessors?: DepositProcessorService,
  ) {}

  @ApiOperation({ summary: 'Health check' })
  @Get()
  @HttpCode(HttpStatus.OK)
  async check() {
    const checks: Record<string, unknown> = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      environmentKind: this.config?.get<string>('ATEVA_ENVIRONMENT_KIND', 'development'),
      environmentId: this.config?.get<string>('ATEVA_ENVIRONMENT_ID', 'local'),
    };

    // A-089: publish the settlement state on the public health contract.
    // `getWaitLaunchMode()` was previously consumed only by the extension ad
    // path, so a developer signing up on the web saw an empty earnings
    // dashboard with no explanation of why nothing could ever accrue. This is
    // a deliberate, non-sensitive disclosure: it reports only which of the
    // three published modes the platform is in, never the underlying
    // configuration. It fails soft — a runtime-config outage must not turn the
    // liveness probe red.
    try {
      checks['waitLaunchMode'] = await this.runtimeConfig.getWaitLaunchMode();
    } catch {
      checks['waitLaunchMode'] = 'unknown';
    }

    // W1.2: report the money-in (deposit) rail on the same public health
    // contract, so ops and the web can tell whether deposits are configured
    // without attempting a real checkout. Non-sensitive (rail name + switch
    // state only, never credentials) and fail-closed: an unreadable config
    // reports `ready: false`, never a confident "deposits work".
    checks['deposits'] = await this.getDepositStatus();

    // Database connectivity check
    try {
      await this.checkDatabase();
      checks['database'] = 'connected';
    } catch {
      checks['database'] = { status: 'error' as const, error: 'Database unreachable' };
      this.logger.error('Health check: database unreachable');
    }

    // Redis connectivity check (abuse controls / rate limiting backing store)
    const redis = await this.redis.check();
    checks['redis'] = redis;

    return checks;
  }

  /**
   * Migration status endpoint — exposes whether the database has pending
   * migrations. Used by the staging/production post-deploy canary (P1 #13),
   * which curls it unauthenticated and reads `upToDate` / `pendingCount`.
   *
   * Two things this endpoint must NOT do, both fixed here:
   *
   * 1. It must not skip throttling. `@SkipThrottle()` is applied to the whole
   *    controller because a 429 on a liveness/readiness probe would get the
   *    container killed — but that is an argument about `/health` and
   *    `/health/ready`, not about this one. This is an ops endpoint, and every
   *    unauthenticated call did an `fs.readdir` of the migrations directory
   *    plus a database query with no limit of any kind. `default: false`
   *    re-enables the throttler for this route only; the canary makes one call
   *    per deploy, so the ceiling is generous by orders of magnitude.
   *
   * 2. It must not publish migration NAMES. Those describe the schema
   *    (`..._add_payout_accounts`) to anyone on the internet, and no caller
   *    ever used them — the canary reads only the boolean and the count. The
   *    count still answers "are we up to date, and by how much"; an operator
   *    who needs the names has the admin-guarded `/health/metrics` or the
   *    database itself.
   */
  @ApiOperation({ summary: 'Migration status' })
  @Get('migrations')
  @SkipThrottle({ default: false })
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  async migrations() {
    const pending = await verifyMigrationsApplied(this.prisma);
    return {
      upToDate: pending.length === 0,
      pendingCount: pending.length,
    };
  }

  @ApiOperation({ summary: 'Readiness check' })
  @Get('ready')
  @HttpCode(HttpStatus.OK)
  async ready() {
    const checks: Record<string, unknown> = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      environmentKind: this.config?.get<string>('ATEVA_ENVIRONMENT_KIND', 'development'),
      environmentId: this.config?.get<string>('ATEVA_ENVIRONMENT_ID', 'local'),
    };
    let ready = true;

    try {
      await this.checkDatabase();
      checks['database'] = 'connected';
    } catch {
      ready = false;
      checks['database'] = { status: 'error' as const, error: 'Database unreachable' };
      this.logger.error('Readiness: database unreachable');
    }

    const redis = await this.redis.check();
    checks['redis'] = redis;
    if (redis.status !== 'connected') {
      ready = false;
    }

    if (!ready) {
      throw new HttpException(checks, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return checks;
  }

  @ApiOperation({ summary: 'Get health metrics' })
  @Get('metrics')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'super_admin')
  @HttpCode(HttpStatus.OK)
  async metrics() {
    const mem = process.memoryUsage();
    const checks: Record<string, unknown> = {
      uptimeSeconds: Math.floor(process.uptime()),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      },
      database: 'unknown',
    };

    try {
      await this.checkDatabase();
      checks['database'] = 'connected';

      const redis = await this.redis.check();
      checks['redis'] = redis;

      const [
        pendingPayouts,
        openFraudFlags,
        activeDevelopers,
        emailQueueDepth,
        webhookStalled,
        webhookLagSeconds,
        overspendAttempts,
        waitPrecision,
      ] = await Promise.all([
        this.prisma.payoutRequest.count({
          where: { status: { in: ['requested', 'under_review', 'approved', 'processing'] } },
        }),
        this.prisma.fraudFlag.count({ where: { status: 'open' } }),
        this.prisma.user.count({ where: { role: 'developer', status: 'active' } }),
        // Email queue depth: pending retries awaiting processing
        this.prisma.emailQueue.count({
          where: { nextRetryAt: { lte: new Date() } },
        }),
        // Webhook events stuck in 'processing' beyond the 30-minute timeout
        this.prisma.webhookEvent.count({
          where: {
            processingStatus: 'processing',
            processedAt: { lt: new Date(Date.now() - 30 * 60 * 1000) },
          },
        }),
        // Webhook lag: age of the oldest unprocessed webhook event (seconds)
        this.computeWebhookLagSeconds(),
        // Overspend attempts: impressions invalidated due to budget exhaustion
        this.prisma.adImpression.count({
          where: { invalidationReason: 'budget_exhausted' },
        }),
        // Wait-detection quality: precision and false-positive rate
        this.computeWaitDetectionQuality(),
      ]);
      checks['counts'] = {
        payoutsInFlight: pendingPayouts,
        openFraudFlags,
        activeDevelopers,
      };
      // Production monitoring for queue depth, webhook lag, overspend attempts,
      // and wait-detection quality (mandatory priority: production monitoring).
      checks['queues'] = {
        emailQueueDepth,
        webhookStalled,
        webhookLagSeconds,
      };
      checks['financial'] = {
        overspendAttempts,
      };
      checks['waitDetection'] = waitPrecision;

      // Money-discrepancy monitoring: compare per-currency ledger totals to
      // detect accounting drift before it compounds.
      // Provider-failure monitoring: count failed payout transactions per
      // provider over the last 24 hours so ops can spot degraded rails.
      const [ledgerDiscrepancies, providerFailures] = await Promise.all([
        this.safeCompute('ledgerDiscrepancies', () => this.computeLedgerDiscrepancies()),
        this.safeCompute('providerFailures', () => this.computeProviderFailures()),
      ]);
      checks['ledgerDiscrepancies'] = ledgerDiscrepancies;
      checks['providerFailures'] = providerFailures;
    } catch {
      checks['database'] = { status: 'error' as const, error: 'Database unreachable' };
      this.logger.error('Metrics: database unreachable');
    }

    return checks;
  }

  /**
   * Resolve the deposit rail's externally-observable state: whether the
   * `deposits.global` switch is on, which processor is configured, and whether
   * the two combine into a ready rail. Mirrors `getWaitLaunchMode()`'s
   * fail-soft contract — a runtime-config outage or an unwired processor must
   * report `ready: false`, never a confident claim about a money path.
   */
  private async getDepositStatus(): Promise<{
    enabled: boolean;
    processor: string | null;
    ready: boolean;
  }> {
    try {
      const enabled = await this.runtimeConfig.isDepositsEnabled();
      const processor = this.depositProcessors?.resolve() ?? null;
      const configured = processor?.isEnabled() ?? false;
      return {
        enabled,
        processor: processor?.name ?? null,
        ready: enabled && configured,
      };
    } catch {
      return { enabled: false, processor: null, ready: false };
    }
  }

  /**
   * Run a metrics computation and return a structured error if it fails,
   * so one failing metric does not swallow the entire /health/metrics response.
   */
  private async safeCompute<T>(
    name: string,
    compute: () => Promise<T>,
  ): Promise<T | { error: string }> {
    try {
      return await compute();
    } catch (err) {
      this.logger.error(
        `Metrics: ${name} computation failed: ${err instanceof Error ? err.message : err}`,
      );
      return { error: 'computation_failed' };
    }
  }

  /**
   * Compute per-currency ledger discrepancies by comparing advertiser spend
   * against the sum of developer earnings, platform fees, and fraud reserves.
   * A non-zero discrepancy indicates accounting drift that should be investigated.
   */
  private async computeLedgerDiscrepancies(): Promise<{
    discrepancies: Array<{
      currency: string;
      netAdvertiserSpendMinor: string;
      netEarningsMinor: string;
      netPlatformFeeMinor: string;
      netReserveMinor: string;
      discrepancyMinor: string;
    }>;
    hasDiscrepancy: boolean;
  }> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        currency: string;
        netAdvertiserSpendMinor: bigint;
        netEarningsMinor: bigint;
        netPlatformFeeMinor: bigint;
        netReserveMinor: bigint;
        discrepancyMinor: bigint;
      }>
    >`
      WITH advertiser_spend AS (
        SELECT
          "currency",
          SUM(
            CASE
              WHEN "entryType" = 'debit' AND "status" IN ('confirmed', 'paid') THEN "amountMinor"
              WHEN "entryType" = 'reversal' AND "status" = 'confirmed' THEN -"amountMinor"
              ELSE 0
            END
          )::bigint AS amount
        FROM "advertiser_ledger"
        GROUP BY "currency"
      ),
      earnings AS (
        SELECT
          "currency",
          SUM(
            CASE
              WHEN "entryType" = 'credit' AND "status" IN ('estimated', 'pending', 'confirmed', 'held', 'paid') THEN "amountMinor"
              WHEN "entryType" = 'debit' AND "status" = 'confirmed' THEN -"amountMinor"
              ELSE 0
            END
          )::bigint AS amount
        FROM "earnings_ledger"
        GROUP BY "currency"
      ),
      platform_fee AS (
        SELECT
          "currency",
          SUM(
            CASE
              WHEN "entryType" = 'credit' AND "bucket" = 'platform_fee' AND "status" = 'confirmed' THEN "amountMinor"
              WHEN "entryType" = 'reversal' AND "bucket" = 'platform_fee' AND "status" = 'confirmed' THEN -"amountMinor"
              ELSE 0
            END
          )::bigint AS amount
        FROM "platform_ledger"
        GROUP BY "currency"
      ),
      fraud_reserve AS (
        SELECT
          "currency",
          SUM(
            CASE
              WHEN "entryType" = 'credit' AND "bucket" = 'fraud_reserve' AND "status" = 'confirmed' THEN "amountMinor"
              WHEN "entryType" = 'reversal' AND "bucket" = 'fraud_reserve' AND "status" = 'confirmed' THEN -"amountMinor"
              ELSE 0
            END
          )::bigint AS amount
        FROM "platform_ledger"
        GROUP BY "currency"
      ),
      referral_bonus AS (
        SELECT
          "currency",
          SUM(
            CASE
              WHEN "entryType" = 'credit' AND "bucket" = 'referral_bonus' AND "status" = 'confirmed' THEN "amountMinor"
              WHEN "entryType" = 'reversal' AND "bucket" = 'referral_bonus' AND "status" = 'confirmed' THEN -"amountMinor"
              ELSE 0
            END
          )::bigint AS amount
        FROM "platform_ledger"
        GROUP BY "currency"
      )
      SELECT
        COALESCE(a."currency", e."currency", pf."currency", fr."currency", rb."currency") AS "currency",
        COALESCE(a.amount, 0)::bigint AS "netAdvertiserSpendMinor",
        COALESCE(e.amount, 0)::bigint AS "netEarningsMinor",
        COALESCE(pf.amount, 0)::bigint AS "netPlatformFeeMinor",
        COALESCE(fr.amount, 0)::bigint AS "netReserveMinor",
        (COALESCE(a.amount, 0) - (COALESCE(e.amount, 0) + COALESCE(pf.amount, 0) + COALESCE(fr.amount, 0) - COALESCE(rb.amount, 0)))::bigint AS "discrepancyMinor"
      FROM advertiser_spend a
      FULL OUTER JOIN earnings e ON a."currency" = e."currency"
      FULL OUTER JOIN platform_fee pf ON COALESCE(a."currency", e."currency") = pf."currency"
      FULL OUTER JOIN fraud_reserve fr ON COALESCE(a."currency", e."currency", pf."currency") = fr."currency"
      FULL OUTER JOIN referral_bonus rb ON COALESCE(a."currency", e."currency", pf."currency", fr."currency") = rb."currency"
      ORDER BY "currency" ASC
    `;

    const discrepancies = rows.map((row) => ({
      currency: row.currency,
      netAdvertiserSpendMinor: row.netAdvertiserSpendMinor.toString(),
      netEarningsMinor: row.netEarningsMinor.toString(),
      netPlatformFeeMinor: row.netPlatformFeeMinor.toString(),
      netReserveMinor: row.netReserveMinor.toString(),
      discrepancyMinor: row.discrepancyMinor.toString(),
    }));

    return {
      discrepancies,
      hasDiscrepancy: discrepancies.some((d) => BigInt(d.discrepancyMinor) !== 0n),
    };
  }

  /**
   * Compute the number of failed payout transactions per provider within the
   * last 24 hours. A transaction is considered a failure if its status is
   * `failed` or a failure reason was recorded. Returns both a per-provider
   * breakdown and an aggregate total for easy alerting.
   */
  private async computeProviderFailures(): Promise<{
    byProvider: Record<string, number>;
    total: number;
  }> {
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await this.prisma.payoutTransaction.groupBy({
      by: ['provider'],
      where: {
        updatedAt: { gte: twentyFourHoursAgo },
        OR: [{ status: 'failed' }, { failureReason: { not: null } }],
      },
      _count: { id: true },
    });

    const byProvider = Object.fromEntries(rows.map((row) => [row.provider, row._count.id]));
    const total = rows.reduce((sum, row) => sum + row._count.id, 0);
    return { byProvider, total };
  }

  /**
   * Compute the age of the oldest unprocessed webhook event in seconds.
   * Returns 0 when no pending/processing events exist.
   */
  private async computeWebhookLagSeconds(): Promise<number> {
    const oldest = await this.prisma.webhookEvent.findFirst({
      where: { processingStatus: { in: ['pending', 'processing'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    if (!oldest) return 0;
    return Math.floor((Date.now() - oldest.createdAt.getTime()) / 1000);
  }

  /**
   * Compute wait-detection quality metrics: precision (high-confidence wait
   * states that were NOT flagged as false-positive / all high-confidence
   * wait states) and the false-positive rate (flagged high-confidence wait
   * states / all high-confidence wait states). Low-confidence events are
   * already blocked from billing, so quality is measured on the billable
   * population only. Only the last 7 days are considered so the signal
   * reflects current detector behaviour, not historical data.
   */
  private async computeWaitDetectionQuality(): Promise<{
    precision: number;
    falsePositiveRate: number;
    totalWaitStates: number;
    flaggedFalsePositives: number;
    lowConfidenceBlocked: number;
    falsePositivesBySignal: Array<{ signal: string; count: number; rate: number }>;
    falsePositivesByReason: Array<{ reason: string; count: number }>;
    signalWeightRecommendations: Array<{
      signal: string;
      currentWeight: number;
      recommendedAction: string;
    }>;
  }> {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [
      totalWaitStates,
      flaggedFalsePositives,
      lowConfidenceBlocked,
      fpBySignalRows,
      fpByReasonRows,
    ] = await Promise.all([
      this.prisma.waitStateEvent.count({
        where: { eventType: 'wait_state_start', createdAt: { gte: sevenDaysAgo } },
      }),
      this.prisma.waitStateEvent.count({
        where: {
          eventType: 'wait_state_start',
          isFalsePositive: true,
          confidence: { gte: MINIMUM_WAIT_CONFIDENCE },
          createdAt: { gte: sevenDaysAgo },
        },
      }),
      // Low-confidence wait states blocked from billing (confidence below
      // threshold or null) — the detector's safety floor.
      this.prisma.waitStateEvent.count({
        where: {
          eventType: 'wait_state_start',
          createdAt: { gte: sevenDaysAgo },
          OR: [{ confidence: null }, { confidence: { lt: MINIMUM_WAIT_CONFIDENCE } }],
        },
      }),
      // Per-signal-type false-positive breakdown: group flagged FPs by the
      // `reason` field (which stores the dominant signal type). This makes
      // the isFalsePositive feedback actionable — operators can see which
      // signal types produce the most FPs and tune weights accordingly.
      this.prisma.waitStateEvent.groupBy({
        by: ['reason'],
        where: {
          eventType: 'wait_state_start',
          isFalsePositive: true,
          confidence: { gte: MINIMUM_WAIT_CONFIDENCE },
          createdAt: { gte: sevenDaysAgo },
        },
        _count: { _all: true },
      }),
      // P1 #16: group by the USER-REPORTED normalized reason (distinct
      // from the detector signal classification above) so release-quality
      // evaluation can see WHY users dispute detections.
      this.prisma.waitStateEvent.groupBy({
        by: ['falsePositiveReason'],
        where: {
          eventType: 'wait_state_start',
          isFalsePositive: true,
          confidence: { gte: MINIMUM_WAIT_CONFIDENCE },
          createdAt: { gte: sevenDaysAgo },
        },
        _count: { _all: true },
      }),
    ]);
    // Precision: high-confidence wait states that were NOT flagged as false
    // positive / all high-confidence wait states. Low-confidence events are
    // already blocked from billing, so precision is measured on the billable
    // population only. The false-positive counts must be scoped to the same
    // high-confidence population so the numerator never underflows.
    const highConfidenceTotal = totalWaitStates - lowConfidenceBlocked;
    const highConfidenceTruePositives = Math.max(0, highConfidenceTotal - flaggedFalsePositives);
    const precision =
      highConfidenceTotal > 0 ? highConfidenceTruePositives / highConfidenceTotal : 1;
    const falsePositiveRate =
      highConfidenceTotal > 0 ? flaggedFalsePositives / highConfidenceTotal : 0;

    // Build per-signal FP breakdown
    const falsePositivesBySignal = fpBySignalRows.map((row) => ({
      signal: row.reason ?? 'unknown',
      count: row._count._all,
      rate: highConfidenceTotal > 0 ? row._count._all / highConfidenceTotal : 0,
    }));

    // P1 #16: per-reported-reason FP breakdown (unreported legacy rows
    // bucket as 'unreported').
    const falsePositivesByReason = fpByReasonRows.map((row) => ({
      reason: row.falsePositiveReason ?? 'unreported',
      count: row._count._all,
    }));

    // Generate weight-tuning recommendations: if a signal type's FP rate
    // exceeds 5%, recommend lowering its weight. This is the feedback
    // consumption mechanism — the isFalsePositive data drives concrete
    // tuning guidance rather than being write-only telemetry.
    const signalWeightRecommendations: Array<{
      signal: string;
      currentWeight: number;
      recommendedAction: string;
    }> = [];
    for (const fp of falsePositivesBySignal) {
      const weight = SIGNAL_WEIGHTS[fp.signal];
      if (weight !== undefined && fp.rate > 0.05) {
        signalWeightRecommendations.push({
          signal: fp.signal,
          currentWeight: weight,
          recommendedAction: `FP rate ${(fp.rate * 100).toFixed(1)}% exceeds 5% threshold — consider lowering weight below ${MINIMUM_WAIT_CONFIDENCE} or adding required co-signals.`,
        });
      }
    }

    return {
      precision,
      falsePositiveRate,
      totalWaitStates,
      flaggedFalsePositives,
      lowConfidenceBlocked,
      falsePositivesBySignal,
      falsePositivesByReason,
      signalWeightRecommendations,
    };
  }

  private async checkDatabase(): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        // Bound both server execution and Prisma pool acquisition. A plain
        // SELECT 1 can otherwise hang readiness indefinitely when Postgres is
        // reachable at the socket layer but saturated/unresponsive.
        await tx.$executeRaw`SET LOCAL statement_timeout = '2000ms'`;
        await tx.$queryRaw`SELECT 1`;
      },
      {
        maxWait: HealthController.DATABASE_PROBE_TIMEOUT_MS,
        timeout: HealthController.DATABASE_PROBE_TIMEOUT_MS + 500,
      },
    );
  }
}
