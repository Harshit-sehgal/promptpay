import { randomUUID } from 'crypto';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { getAdvertiserBalance } from '../common/utils/advertiser-balance';
import { backgroundJobsEnabled } from '../common/utils/background-jobs';
import { acquireCronLease } from '../common/utils/cron-lease';
import { envNumber } from '../common/utils/env-number';
import { PrismaService } from '../config/prisma.service';

/**
 * Campaign spend guardrail cron.
 *
 * Active campaigns can race against budget exhaustion or advertiser balance
 * depletion between ad requests. While the serving path atomically rejects
 * individual impressions that would overspend, a campaign that hits its
 * budget or runs out of advertiser funds should be paused so it stops
 * appearing in `requestAd` eligibility scans and advertisers get a clear
 * signal.
 *
 * This cron runs periodically (default 5 minutes), scans active campaigns,
 * and auto-pauses any campaign where:
 *   - budgetSpentMinor >= budgetTotalMinor (budget exhausted), or
 *   - the advertiser's funded balance in the campaign currency is zero/negative.
 *
 * Pausing is idempotent and audited. The cron uses a cross-replica lease so
 * only one API instance performs the scan in a multi-instance deployment.
 */
@Injectable()
export class CampaignSpendGuardCron implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CampaignSpendGuardCron.name);
  private readonly ownerId = randomUUID();
  private intervalId?: NodeJS.Timeout;
  private running = false;

  private readonly BATCH_SIZE = envNumber('CAMPAIGN_SPEND_GUARD_BATCH_SIZE', 500, 1, 5_000);
  private readonly MAX_SCAN_PER_TICK = 5_000;

  private readonly INTERVAL_MS = Math.min(
    Math.max(Number(process.env.CAMPAIGN_SPEND_GUARD_INTERVAL_MS) || 300_000, 30_000),
    3_600_000,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    if (!backgroundJobsEnabled()) return;
    this.logger.log('Starting campaign spend guard cron...');
    this.intervalId = setInterval(() => {
      void this.tick();
    }, this.INTERVAL_MS);
    this.intervalId.unref?.();
  }

  onModuleDestroy() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.logger.log('Campaign spend guard cron stopped.');
    }
  }

  async tick(): Promise<{ paused: number; scanned: number }> {
    if (this.running) {
      this.logger.warn('Campaign spend guard already running — skipping overlapping run');
      return { paused: 0, scanned: 0 };
    }
    this.running = true;
    try {
      if (
        !(await acquireCronLease(
          this.prisma,
          'campaign-spend-guard',
          this.ownerId,
          this.INTERVAL_MS - 1_000,
        ))
      ) {
        return { paused: 0, scanned: 0 };
      }

      let cursorId: string | undefined;
      let scanned = 0;
      let paused = 0;
      const balanceMap = new Map<string, bigint>();

      while (scanned < this.MAX_SCAN_PER_TICK) {
        const pageSize = Math.min(this.BATCH_SIZE, this.MAX_SCAN_PER_TICK - scanned);
        const campaigns = await this.prisma.campaign.findMany({
          where: { status: 'active', ...(cursorId ? { id: { gt: cursorId } } : {}) },
          orderBy: { id: 'asc' },
          take: pageSize,
          select: {
            id: true,
            name: true,
            advertiserId: true,
            currency: true,
            bidAmountMinor: true,
            budgetTotalMinor: true,
            budgetSpentMinor: true,
            budgetReservedMinor: true,
          },
        });
        if (campaigns.length === 0) break;

        scanned += campaigns.length;
        cursorId = campaigns[campaigns.length - 1].id;

        const missingBalanceCampaigns = campaigns.filter(
          (c) => !balanceMap.has(`${c.advertiserId}:${c.currency}`),
        );
        if (missingBalanceCampaigns.length > 0) {
          const fetched = await this.getAdvertiserBalances(missingBalanceCampaigns);
          for (const [k, v] of fetched) {
            balanceMap.set(k, v);
          }
        }

        for (const campaign of campaigns) {
          const reason = this.evaluateCampaign(campaign, balanceMap);
          if (reason) {
            const didPause = await this.pauseCampaign(campaign, reason);
            if (didPause) paused++;
          }
        }

        if (campaigns.length < pageSize) break;
      }

      if (paused > 0) {
        this.logger.log(`Campaign spend guard paused ${paused} campaign(s).`);
      }
      return { paused, scanned };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Campaign spend guard failed: ${msg}`);
      return { paused: 0, scanned: 0 };
    } finally {
      this.running = false;
    }
  }

  private async getAdvertiserBalances(
    campaigns: Array<{ advertiserId: string; currency: string }>,
  ): Promise<Map<string, bigint>> {
    const keys = new Map<string, { advertiserId: string; currency: string }>();
    for (const c of campaigns) {
      keys.set(`${c.advertiserId}:${c.currency}`, {
        advertiserId: c.advertiserId,
        currency: c.currency,
      });
    }
    const balances = new Map<string, bigint>();
    await Promise.all(
      [...keys.values()].map(async ({ advertiserId, currency }) => {
        const balance = await getAdvertiserBalance(this.prisma, advertiserId, currency);
        balances.set(`${advertiserId}:${currency}`, balance);
      }),
    );
    return balances;
  }

  private evaluateCampaign(
    campaign: {
      id: string;
      name: string;
      advertiserId: string;
      currency: string;
      bidAmountMinor?: bigint;
      budgetTotalMinor: bigint;
      budgetSpentMinor: bigint;
      budgetReservedMinor: bigint;
    },
    balanceMap: Map<string, bigint>,
  ): 'budget_exhausted' | 'advertiser_balance_depleted' | null {
    // Pause when committed + reserved cannot cover even one more charge
    // (`bidAmountMinor`, or 1n fallback for legacy partial fixtures).
    const minCharge = campaign.bidAmountMinor ?? 1n;
    if (
      campaign.budgetSpentMinor + campaign.budgetReservedMinor + minCharge >
      campaign.budgetTotalMinor
    ) {
      return 'budget_exhausted';
    }
    const balance = balanceMap.get(`${campaign.advertiserId}:${campaign.currency}`) ?? 0n;
    if (balance < minCharge) {
      return 'advertiser_balance_depleted';
    }
    return null;
  }

  private async pauseCampaign(
    campaign: {
      id: string;
      name: string;
      advertiserId: string;
      currency: string;
      budgetTotalMinor: bigint;
      budgetSpentMinor: bigint;
    },
    reason: 'budget_exhausted' | 'advertiser_balance_depleted',
  ): Promise<boolean> {
    try {
      const didPause = await this.prisma.$transaction(async (tx) => {
        const result = await tx.campaign.updateMany({
          where: { id: campaign.id, status: 'active' },
          data: { status: 'paused', pausedAt: new Date() },
        });
        if (result.count === 0) {
          // Another replica already paused it; no-op.
          return false;
        }
        // Auto-pause is a money-relevant state change; the audit must be part
        // of the same transaction so a rolled-back pause never leaves a success
        // record, and a failed audit write fails the pause.
        await this.audit.logStrict(
          {
            actorId: 'system',
            actorRole: 'system',
            action: 'auto_pause_campaign',
            targetType: 'campaign',
            targetId: campaign.id,
            afterSnap: {
              reason,
              budgetTotalMinor: String(campaign.budgetTotalMinor),
              budgetSpentMinor: String(campaign.budgetSpentMinor),
              currency: campaign.currency,
            },
          },
          tx,
        );
        return true;
      });
      if (didPause) {
        this.logger.log(
          `Paused campaign ${campaign.id} (${campaign.name}): ${reason}. Spent ${campaign.budgetSpentMinor}/${campaign.budgetTotalMinor} ${campaign.currency}.`,
        );
      }
      return didPause;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to auto-pause campaign ${campaign.id}: ${msg}`);
      return false;
    }
  }
}
