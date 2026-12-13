import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Prisma } from '@ateva/db';
import { primaryCurrency, REFERRAL, referralFirstPayoutThresholdMinor } from '@ateva/shared';

import { isUniqueConstraintViolation } from '../common/utils/errors';
import { PrismaService } from '../config/prisma.service';
import { LedgerService } from '../ledger/ledger.service';

@Injectable()
export class ReferralService {
  private readonly webBaseUrl: string;
  private readonly logger = new Logger(ReferralService.name);

  constructor(
    private prisma: PrismaService,
    private ledger: LedgerService,
    private config: ConfigService,
  ) {
    this.webBaseUrl = this.config.get<string>('WEB_BASE_URL', 'http://localhost:3000');
  }

  /** Get the user's own referral info: code, count, link, rewards earned */
  async getReferralInfo(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { referralCode: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const code = user.referralCode;
    if (!code) {
      return {
        referralCode: null,
        referralCount: 0,
        referralLink: null,
        rewardsEarnedMinor: 0,
        rewardsEarnedByCurrency: {},
        referrals: [],
      };
    }

    const [referralCount, rewardGroups] = await Promise.all([
      this.prisma.referral.count({ where: { referrerId: userId } }),
      this.prisma.referralReward.groupBy({
        by: ['currency'],
        where: { userId, status: { notIn: ['reversed', 'void'] } },
        _sum: { amountMinor: true },
      }),
    ]);
    const rewardsEarnedByCurrency = Object.fromEntries(
      rewardGroups.map((row) => [row.currency, row._sum.amountMinor ?? 0n]),
    );

    const referrals = await this.prisma.referral.findMany({
      where: { referrerId: userId },
      include: {
        referred: { select: { email: true, name: true, createdAt: true } },
        rewards: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      referralCode: code,
      referralCount,
      referralLink: `${this.webBaseUrl}/auth/signup?ref=${code}`,
      rewardsEarnedMinor: rewardsEarnedByCurrency[primaryCurrency(rewardsEarnedByCurrency)] ?? 0n,
      rewardsEarnedByCurrency,
      referrals: referrals.map((r) => ({
        id: r.id,
        referredEmail: maskEmail(r.referred.email),
        referredName: r.referred.name,
        status: r.status,
        createdAt: r.createdAt,
        rewards: r.rewards.map((rw) => ({
          amountMinor: rw.amountMinor,
          currency: rw.currency,
          status: rw.status,
        })),
      })),
    };
  }

  /** Apply a referral code for a user who signed up without one */
  async applyReferralCode(userId: string, code: string) {
    // Normalize the code
    const normalized = code.trim().toUpperCase();

    // Find the referrer by the code
    const referrer = await this.prisma.user.findUnique({
      where: { referralCode: normalized },
    });
    if (!referrer) {
      throw new BadRequestException('Invalid referral code');
    }
    // Banned / restricted users cannot earn referral rewards. Their code
    // stays in the DB but is rejected at apply-time and reward-time.
    if (referrer.status !== 'active') {
      throw new BadRequestException('Invalid referral code');
    }

    // Prevent self-referral
    if (referrer.id === userId) {
      throw new BadRequestException('You cannot refer yourself');
    }

    // Prevent re-referral — user already referred. The schema's @@unique([referredId])
    // is the authoritative guard (closes the TOCTOU race between findFirst and create);
    // we check here for a clean error message in the no-race case.
    const existingReferred = await this.prisma.referral.findFirst({
      where: { referredId: userId },
    });
    if (existingReferred) {
      throw new BadRequestException('You have already used a referral code');
    }

    // Prevent reciprocal referral loops (A refers B, then B tries to refer A):
    // each member of the pair would earn a reward for the same relationship —
    // a classic abuse pattern. The reverse edge is blocked when this pair
    // already has a referral in the opposite direction.
    const reciprocal = await this.prisma.referral.findFirst({
      where: { referrerId: userId, referredId: referrer.id },
    });
    if (reciprocal) {
      throw new BadRequestException('Referral loops are not allowed');
    }

    // Create the referral record — catch DB-level unique-constraint violation
    // (P2002 on @@unique([referredId]) for the concurrent race window).
    try {
      const referral = await this.prisma.referral.create({
        data: {
          referrerId: referrer.id,
          referredId: userId,
          code: `ref_${userId.slice(0, 8)}_${Date.now()}`,
          status: 'pending',
        },
      });

      return {
        referralId: referral.id,
        referrerEmail: maskEmail(referrer.email),
      };
    } catch (err: unknown) {
      if (isUniqueConstraintViolation(err)) {
        throw new BadRequestException('You have already used a referral code');
      }
      throw err;
    }
  }

  /** Process referral reward when referred user meets criteria (first payout completed).
   *
   *  This is a money-mutation path called by the payout service after a payout is
   *  marked paid. It must be idempotent and race-safe:
   *  - The `referralReward` table has `@@unique([referralId])` on the underlying DB
   *    schema, so a duplicate reward create throws P2002 and is caught.
   *  - The existence check + create are wrapped inside `$transaction` so two
   *    concurrent calls cannot both pass the check and only one create survives.
   *  - The referral status update uses CAS (`status !== 'rewarded'`) so the
   *    right-wins pattern is clean. */
  async processReferralRewards(referredUserId: string) {
    // Find the referral for this user
    const referral = await this.prisma.referral.findFirst({
      where: { referredId: referredUserId },
      include: { rewards: true, referrer: { select: { status: true } } },
    });

    if (!referral) return null;

    // Banned / restricted referrers shouldn't receive rewards. If their
    // status changed after the referral was created (e.g. suspended for
    // fraud), skip the reward.
    if (referral.referrer.status !== 'active') return null;

    // Pre-flight checks outside the transaction — cheap filters that reject
    // the vast majority of calls before opening a tx.
    const existingReward = referral.rewards.find(
      (r) => r.status !== 'reversed' && r.status !== 'void',
    );
    if (existingReward) return null;

    // Check that the referred user has at least one settled payout. Do not
    // refuse retries if a second payout already settled before an earlier
    // transient failure was retried; idempotency is enforced by the unique
    // reward / atomic `pending` -> `rewarded` claim below.
    const paidPayouts = await this.prisma.payoutRequest.count({
      where: { userId: referredUserId, status: 'paid' },
    });
    if (paidPayouts < 1) return null;

    // Verify the first paid payout meets the currency-specific threshold (~$10 USD)
    const firstPaidPayout = await this.prisma.payoutRequest.findFirst({
      where: { userId: referredUserId, status: 'paid' },
      orderBy: { createdAt: 'asc' },
      include: { allocations: true },
    });
    if (!firstPaidPayout) return null;

    const totalPaidMinor = firstPaidPayout.allocations.reduce((sum, a) => sum + a.amountMinor, 0n);
    if (totalPaidMinor < referralFirstPayoutThresholdMinor(firstPaidPayout.currency)) return null;

    const rewardAmount = BigInt(REFERRAL.REWARD_AMOUNT_MINOR);

    // Create the platformLedger credit, ReferralReward, and earningsLedger
    // credit atomically inside a compare-and-set referral status claim. Catch
    // P2002 outside the transaction so a unique violation never issues further
    // queries on an aborted Postgres transaction.
    let result: {
      referralId: string;
      referrerId: string;
      amountMinor: bigint;
      currency: string;
    } | null = null;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const insideReward = await tx.referralReward.findFirst({
          where: {
            referralId: referral.id,
            status: { notIn: ['reversed', 'void'] },
          },
        });
        if (insideReward) return null;

        const claimed = await tx.referral.updateMany({
          where: { id: referral.id, status: 'pending' },
          data: { status: 'rewarded' },
        });
        if (claimed.count === 0) return null;

        await tx.platformLedger.create({
          data: {
            entryType: 'credit',
            status: 'confirmed',
            amountMinor: rewardAmount,
            currency: REFERRAL.CURRENCY,
            bucket: 'referral_bonus',
            referenceId: referral.id,
            idempotencyKey: `ref-rew-${referral.id}`,
            description: `Referral reward for referring user ${referredUserId}`,
          },
        });
        await tx.referralReward.create({
          data: {
            referralId: referral.id,
            userId: referral.referrerId,
            amountMinor: rewardAmount,
            currency: REFERRAL.CURRENCY,
            status: 'confirmed',
          },
        });
        // A-041: make the referral reward payoutable developer earnings.
        await tx.earningsLedger.create({
          data: {
            userId: referral.referrerId,
            campaignId: null,
            entryType: 'credit',
            status: 'confirmed',
            amountMinor: rewardAmount,
            currency: REFERRAL.CURRENCY,
            idempotencyKey: `ref-rew-earn-${referral.id}`,
            description: `Referral reward earnings for referring user ${referredUserId}`,
          },
        });

        return {
          referralId: referral.id,
          referrerId: referral.referrerId,
          amountMinor: rewardAmount,
          currency: REFERRAL.CURRENCY,
        };
      });
    } catch (err: unknown) {
      if (isUniqueConstraintViolation(err)) {
        return null;
      }
      throw err;
    }

    // Audit: referral reward is a money-mutation path (platformLedger credit +
    // earningsLedger credit + referralReward + referral status flip all land
    // atomically above). Surface a forensic record of the credited reward so a
    // later payout against this balance is traceable. Logged only when the
    // transaction actually committed a reward — idempotent no-ops (null result)
    // are intentionally silent to avoid audit noise on retried/duplicate calls.
    if (result) {
      void this.ledger.audit
        .log({
          actorId: 'referral_service',
          actorRole: 'system',
          action: 'process_referral_rewards',
          targetType: 'referral',
          targetId: result.referralId,
          beforeSnap: {
            referredUserId,
            referrerId: result.referrerId,
            rewardAmountMinor: result.amountMinor.toString(),
            currency: result.currency,
          },
        })
        .catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          console.warn(`[ReferralService] audit log failure: ${msg}`);
        });
    }
    return result;
  }

  /**
   * Reverse a single referral reward.
   *
   * processReferralRewards writes three rows (platformLedger credit in
   * bucket `referral_bonus`, a `referralReward`, and an `earningsLedger` credit)
   * but no code path ever reversed them — a banned/confirmed-fraud referrer kept
   * the bonus forever because `reverseEarnings` is keyed on impressionId/clickId
   * which referral earnings rows never carry. This method is the missing inverse:
   * it flips the `referralReward` to `reversed`, writes a compensating
   * `platformLedger` reversal in the `referral_bonus` bucket, and flips the
   * matching `earningsLedger` credit to `reversed`.
   *
   * All three writes are idempotent on their statuses / unique idempotency keys,
   * so a repeated call (or a concurrent one) is a clean no-op. If the earnings row
   * already flowed to `paid` (payout already settled), the credit cannot be
   * clawed back by a status flip; the row is left untouched and the caller should
   * surface the `paidSkipped` count to route the user into recovery-debt instead.
   *
   * Accepts an optional transaction client so fraud resolution can reverse the
   * referral reward inside the same locked transaction as the flag flip.
   */
  async reverseReferralReward(
    referralId: string,
    reason: string,
    transactionClient?: Prisma.TransactionClient,
  ): Promise<{ reversed: number; paidSkipped: number }> {
    const execute = async (tx: Prisma.TransactionClient) => {
      // 1. Flip the referralReward row(s) to `reversed` (CAS on non-terminal
      //    status). The @@unique([referralId]) guarantees at most one reward.
      const rewardFlip = await tx.referralReward.updateMany({
        where: { referralId, status: 'confirmed' },
        data: { status: 'reversed' },
      });
      if (rewardFlip.count === 0) {
        // Either no reward was ever created for this referral, or it was already
        // reversed. Idempotent no-op — nothing to compensate.
        return { reversed: 0, paidSkipped: 0 };
      }

      // 2. Read the matching earningsLedger credit to recover the canonical
      //    amountMinor + currency (the reward row and earnings row share the
      //    same value by construction). Rows already `paid` cannot be clawed
      //    back by a status flip — surface that as paidSkipped for recovery-debt.
      const earningsRow = await tx.earningsLedger.findUnique({
        where: { idempotencyKey: `ref-rew-earn-${referralId}` },
      });
      let paidSkipped = 0;
      if (earningsRow) {
        if (earningsRow.status === 'paid') {
          paidSkipped = 1;
          await tx.earningsLedger.upsert({
            where: { idempotencyKey: `ref-rew-paid-debt-${referralId}-${earningsRow.id}` },
            create: {
              userId: earningsRow.userId,
              entryType: 'debit',
              status: 'confirmed',
              amountMinor: earningsRow.amountMinor,
              currency: earningsRow.currency,
              availableAt: null,
              idempotencyKey: `ref-rew-paid-debt-${referralId}-${earningsRow.id}`,
              description: `Recovery debt for paid referral reward ${referralId}: ${reason}`,
            },
            update: {},
          });
        } else {
          // Flip confirmed / held / pending / estimated → reversed.
          await tx.earningsLedger.update({
            where: { id: earningsRow.id },
            data: {
              status: 'reversed',
              heldByFlagId: null,
              description: `Reversed: ${reason}`,
            },
          });
        }
      }

      // 3. Compensating platformLedger reversal in the referral_bonus bucket —
      //    zeroes out the credit written at reward time so the referral_bonus
      //    bucket net returns to its pre-reward balance. Use upsert instead of
      //    catching P2002 inside the interactive Postgres transaction (which
      //    would mark the tx aborted with 25P02).
      const reversalAmount = earningsRow?.amountMinor ?? 0n;
      const reversalCurrency = earningsRow?.currency ?? REFERRAL.CURRENCY;
      const platKey = `ref-rew-${referralId}-rev`;
      await tx.platformLedger.upsert({
        where: { idempotencyKey: platKey },
        create: {
          entryType: 'reversal',
          status: 'confirmed',
          amountMinor: reversalAmount,
          currency: reversalCurrency,
          bucket: 'referral_bonus',
          referenceId: referralId,
          idempotencyKey: platKey,
          description: `Referral reward reversed: ${reason}`,
        },
        update: {},
      });

      return { reversed: rewardFlip.count, paidSkipped };
    };

    if (transactionClient) return execute(transactionClient);
    return this.prisma.$transaction(execute);
  }

  /**
   * Reverse every non-terminal referral reward credited to a user (referrer).
   * The entry point for fraud/ban: when a referrer is confirmed fraudulent or
   * banned, claw back ALL their outstanding referral bonuses atomically.
   * Returns the aggregate `{ reversed, paidSkipped }` so the caller can surface
   * any payouts that already settled (those become recovery-debt cases).
   */
  async reverseAllReferralRewardsForUser(
    referrerUserId: string,
    reason: string,
    transactionClient?: Prisma.TransactionClient,
  ): Promise<{ reversed: number; paidSkipped: number }> {
    const execute = async (tx: Prisma.TransactionClient) => {
      const rewards = await tx.referralReward.findMany({
        where: { userId: referrerUserId, status: 'confirmed' },
        select: { referralId: true },
      });
      let reversed = 0;
      let paidSkipped = 0;
      for (const r of rewards) {
        const res = await this.reverseReferralReward(r.referralId, reason, tx);
        reversed += res.reversed;
        paidSkipped += res.paidSkipped;
      }
      return { reversed, paidSkipped };
    };
    if (transactionClient) return execute(transactionClient);
    return this.prisma.$transaction(execute);
  }

  /** Bounded retry worker for paid users whose first-payout reward is pending. */
  async reconcilePendingReferralRewards(limit = 100) {
    const take = Math.min(Math.max(Math.trunc(limit), 1), 500);
    const candidates = await this.prisma.referral.findMany({
      where: {
        status: 'pending',
        referrer: { status: 'active' },
        referred: { payoutRequests: { some: { status: 'paid' } } },
      },
      select: { id: true, referredId: true },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take,
    });
    let rewarded = 0;
    let failed = 0;
    for (const candidate of candidates) {
      try {
        const result = await this.processReferralRewards(candidate.referredId);
        if (result) {
          rewarded++;
        } else {
          // Rotate ineligible / already-below-threshold rows to the back of the
          // `updatedAt asc` queue so newer referrals are never starved.
          await this.prisma.referral.updateMany({
            where: { id: candidate.id, status: 'pending' },
            data: { updatedAt: new Date() },
          });
        }
      } catch (err: unknown) {
        failed++;
        this.logger.error(
          `Pending referral reconciliation failed for referredUserId=${candidate.referredId}: ${
            err instanceof Error ? err.message : err
          }`,
        );
      }
    }
    return { checked: candidates.length, rewarded, failed, hasMore: candidates.length === take };
  }

  /** Get referral history: list of referrals made by the user with status */
  async getReferralHistory(userId: string) {
    const referrals = await this.prisma.referral.findMany({
      where: { referrerId: userId },
      include: {
        referred: { select: { email: true, name: true, createdAt: true } },
        rewards: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return referrals.map((r) => ({
      id: r.id,
      referredEmail: maskEmail(r.referred.email),
      referredName: r.referred.name,
      code: r.code,
      status: r.status,
      createdAt: r.createdAt,
      totalRewardsMinor: r.rewards.reduce(
        (sum, rw) =>
          rw.status === 'reversed' || rw.status === 'void' ? sum : sum + rw.amountMinor,
        0n,
      ),
    }));
  }
}

function maskEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0 || atIndex === email.length - 1) return '***';
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  return `${local[0]}***@${domain}`;
}
