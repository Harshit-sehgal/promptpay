import { ConflictException, NotFoundException } from '@nestjs/common';

import { Prisma } from '@ateva/db';
import { payoutMinimumMinor } from '@ateva/shared';

import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../config/prisma.service';
import { PLATFORM_BUCKETS } from '../../ledger/ledger.constants';
import { isSerializationError } from './errors';

const EARNINGS_OBLIGATION_STATUSES = ['estimated', 'pending', 'confirmed', 'held'] as const;
const NONTERMINAL_PAYOUT_STATUSES = [
  'draft',
  'requested',
  'under_review',
  'approved',
  'processing',
] as const;
const CAMPAIGN_OBLIGATION_STATUSES = ['submitted', 'approved', 'active', 'paused'] as const;

export interface EraseAccountOptions {
  forfeitBalance?: boolean;
}

export interface EraseAccountAuditInput {
  actorId: string;
  actorRole: string;
  action?: string;
}

/**
 * Erase direct account identifiers without silently forfeiting or stranding
 * money. The user row is retained as a pseudonymous FK anchor for financial,
 * fraud, consent, and audit records required for reconciliation/legal proof.
 *
 * When `forfeitBalance` is true, remaining earnings below the forfeit threshold
 * (payout minimum) are reversed as 'forfeited_on_account_deletion' before the
 * preflight check, enabling GDPR erasure for users with sub-threshold balance.
 */
export async function eraseAccountIdentity(
  prisma: PrismaService,
  userId: string,
  options: EraseAccountOptions = {},
  audit?: AuditService,
  auditEntry?: EraseAccountAuditInput,
): Promise<{ deleted: true; priorEmail: string }> {
  // SERIALIZABLE is required here (the financial preflight and the erasure
  // writes must see one consistent snapshot), which means Postgres may abort
  // this transaction with a 40001 write conflict whenever an unrelated
  // concurrent request writes an overlapping range — audit_logs in particular
  // is appended to by nearly every request. That abort is retryable, not a
  // failure: without this loop a GDPR Article 17 erasure surfaces as an
  // unhandled 500 purely because the system was busy.
  //
  // Retrying is safe because the transaction re-reads the user inside the
  // advisory lock and returns early once `status === 'deleted'`.
  let attempt = 0;
  for (;;) {
    try {
      return await eraseAccountIdentityOnce(prisma, userId, options, audit, auditEntry);
    } catch (error) {
      if (!isSerializationError(error) || ++attempt >= ERASURE_MAX_SERIALIZATION_RETRIES) {
        throw error;
      }
      // EXPONENTIAL backoff with full jitter. This transaction reads and writes
      // a dozen tables and runs for the better part of a second, so Postgres's
      // SSI can abort it on a read-write dependency cycle with unrelated
      // traffic. A tight fixed delay just replays every retry inside the same
      // contention burst — the retries must outlast it, not race it.
      const ceiling = Math.min(
        ERASURE_BACKOFF_BASE_MS * 2 ** (attempt - 1),
        ERASURE_BACKOFF_CAP_MS,
      );
      await new Promise((resolve) => setTimeout(resolve, Math.random() * ceiling));
    }
  }
}

/** Maximum SERIALIZABLE retries before an erasure is reported as failed. */
const ERASURE_MAX_SERIALIZATION_RETRIES = 8;
const ERASURE_BACKOFF_BASE_MS = 50;
const ERASURE_BACKOFF_CAP_MS = 2_000;

function eraseAccountIdentityOnce(
  prisma: PrismaService,
  userId: string,
  options: EraseAccountOptions = {},
  audit?: AuditService,
  auditEntry?: EraseAccountAuditInput,
): Promise<{ deleted: true; priorEmail: string }> {
  return prisma.$transaction(
    async (tx) => {
      // Serialize concurrent erasure attempts for this subject. Financial write
      // paths still enforce their own locks/status gates; the preflight plus
      // final user/campaign updates make deletion fail closed rather than
      // converting live value into anonymous/unclaimable value.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`account-erasure:${userId}`}))`;

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, status: true },
      });
      if (!user) throw new NotFoundException('User not found');
      if (user.status === 'deleted') return { deleted: true as const, priorEmail: user.email };

      await assertNoFinancialErasureObligations(tx, userId, options);

      const advertiser = await tx.advertiser.findUnique({
        where: { userId },
        select: { id: true },
      });
      const deletedEmail = `deleted-${userId}@example.invalid`;
      const now = new Date();

      // Per-row device pseudonyms preserve uniqueness while invalidating every
      // event credential and removing client/device descriptors.
      await tx.$executeRaw`
        UPDATE "devices"
        SET "fingerprintHash" = 'deleted-' || "id",
            "eventSecret" = NULL,
            "publicKey" = NULL,
            "extensionVersion" = NULL,
            "platform" = NULL
        WHERE "userId" = ${userId}
      `;

      await tx.deviceRecoveryToken.updateMany({
        where: { OR: [{ userId }, { createdByUserId: userId }] },
        data: { revokedAt: now, reason: null },
      });
      await tx.session.updateMany({
        where: { userId },
        data: { revoked: true, deviceHash: null, ipHash: null },
      });
      await tx.apiKey.updateMany({
        where: {
          OR: [{ ownerId: userId }, ...(advertiser ? [{ advertiserId: advertiser.id }] : [])],
        },
        data: { isActive: false },
      });
      // Remove the payout destination and every derived/storage-only value in
      // one set-based write. A per-account tombstone preserves no subject id and
      // stays unique enough for operator triage without retaining the original
      // ciphertext or its deterministic HMAC. The financial preflight above has
      // already ruled out nonterminal payouts, so any stale initiation fence can
      // be cleared safely during erasure.
      await tx.$executeRaw`
        UPDATE "payout_accounts"
        SET "destination" = 'deleted-' || "id",
            "destination_hmac" = NULL,
            "encryption_migrated_at" = NULL,
            "verification_rejected_at" = NULL,
            "initiation_payout_id" = NULL,
            "isActive" = false,
            "isVerified" = false,
            "is_frozen" = false,
            "updatedAt" = NOW()
        WHERE "userId" = ${userId}
      `;
      await tx.userSettings.updateMany({
        where: { userId },
        data: {
          adsEnabled: false,
          quietMode: false,
          timezone: null,
          blockedCategories: [],
        },
      });
      await Promise.all([
        tx.waitStateEvent.updateMany({
          where: { userId },
          data: { ipHash: null, falsePositiveNote: null },
        }),
        tx.adImpression.updateMany({ where: { userId }, data: { ipHash: null } }),
        tx.adClick.updateMany({ where: { userId }, data: { ipHash: null } }),
        tx.adReport.updateMany({ where: { userId }, data: { details: null } }),
        tx.emailQueue.deleteMany({ where: { to: user.email } }),
      ]);

      if (advertiser) {
        // The preflight rejects submitted/approved/active/paused campaigns.
        // Archive any remaining draft/rejected rows so a deleted account has
        // no path back into ad serving.
        await tx.campaign.updateMany({
          where: { advertiserId: advertiser.id, status: { not: 'archived' } },
          data: { status: 'archived', archivedAt: now },
        });
        await tx.advertiser.update({
          where: { id: advertiser.id },
          data: {
            companyName: 'Deleted Advertiser',
            billingEmail: deletedEmail,
            websiteUrl: null,
            stripeCustomerId: null,
          },
        });
      }

      // Consent rows remain as legal proof, but discard free-form metadata and
      // retain only the capture method. This prevents arbitrary historical
      // metadata from defeating erasure while preserving proof provenance.
      await tx.$executeRaw`
        UPDATE "consents"
        SET "metadata" = CASE
          WHEN jsonb_typeof("metadata") = 'object' AND "metadata" ? 'method'
            THEN jsonb_build_object('method', "metadata"->'method')
          ELSE NULL
        END
        WHERE "userId" = ${userId}
      `;

      // Admin CRM notes and tags about this person can hold free-form personal
      // data and carry no foreign key (subjectId is polymorphic), so they are
      // deleted here with the rest of the erasure. Notes this user AUTHORED as
      // an admin are not touched: they are about other people, and the
      // retained user row is already de-identified.
      // Same lock the CRM note/tag writers take, so none can commit after this.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`person-subject:user:${userId}`}))`;
      await tx.personNote.deleteMany({ where: { subjectType: 'user', subjectId: userId } });
      await tx.personTag.deleteMany({ where: { subjectType: 'user', subjectId: userId } });

      const auditIdentities = [userId, ...(advertiser ? [advertiser.id] : [])];
      // Retain actor/action/target/time as de-identified forensic facts, but
      // remove IP pseudonyms and arbitrary snapshots that can contain old
      // contact text. The deletion audit written after this transaction must
      // likewise omit ipHash at the interceptor boundary.
      const auditScrub = { ipHash: null, beforeSnap: Prisma.DbNull, afterSnap: Prisma.DbNull };
      // Deliberately TWO indexed statements rather than one `OR`. Postgres
      // cannot use an index for a disjunction across two columns here and fell
      // back to a sequential scan — which, under this SERIALIZABLE transaction,
      // takes a RELATION-level predicate lock on audit_logs and conflicts with
      // every concurrent audit INSERT (i.e. almost every other request). The
      // erasure then aborted with a 40001 write conflict under any real load.
      // Each statement below seeks its own index
      // (`audit_logs_actorId_createdAt_idx`, `audit_logs_targetId_idx`).
      await tx.auditLog.updateMany({
        where: { actorId: { in: auditIdentities } },
        data: auditScrub,
      });
      await tx.auditLog.updateMany({
        where: { targetId: { in: auditIdentities } },
        data: auditScrub,
      });
      await tx.auditOutbox.updateMany({
        where: { actorId: { in: auditIdentities } },
        data: auditScrub,
      });
      await tx.auditOutbox.updateMany({
        where: { targetId: { in: auditIdentities } },
        data: auditScrub,
      });

      await tx.user.update({
        where: { id: userId },
        data: {
          status: 'deleted',
          email: deletedEmail,
          passwordHash: null,
          googleId: null,
          githubId: null,
          googleVerified: false,
          githubVerified: false,
          emailVerified: false,
          twoFactorEnabled: false,
          twoFactorSecret: null,
          twoFactorBackupCodeHashes: [],
          twoFactorLastTotpStep: null,
          name: null,
          referralCode: null,
          country: null,
        },
      });

      // Account deletion is an irreversible, security-critical action. The
      // audit must be part of the same transaction so a rolled-back deletion
      // never leaves a false success record.
      if (audit && auditEntry) {
        await audit.logStrict(
          {
            actorId: auditEntry.actorId,
            actorRole: auditEntry.actorRole,
            action: auditEntry.action ?? 'delete_account',
            targetType: 'user',
            targetId: userId,
            beforeSnap: { status: user.status, emailErased: true },
          },
          tx,
        );
      }

      return { deleted: true as const, priorEmail: user.email };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 },
  );
}

async function assertNoFinancialErasureObligations(
  tx: Prisma.TransactionClient,
  userId: string,
  options: EraseAccountOptions = {},
): Promise<void> {
  const [earningsRows, recoveryCase, payout, advertiser] = await Promise.all([
    tx.earningsLedger.groupBy({
      by: ['currency', 'entryType', 'status'],
      where: {
        userId,
        status: { in: [...EARNINGS_OBLIGATION_STATUSES] },
        entryType: { in: ['credit', 'debit'] },
      },
      _sum: { amountMinor: true },
    }),
    tx.recoveryDebtCase.findFirst({
      where: { userId, status: { in: ['open', 'in_collections'] } },
      select: { id: true, status: true },
    }),
    tx.payoutRequest.findFirst({
      where: { userId, status: { in: [...NONTERMINAL_PAYOUT_STATUSES] } },
      select: { id: true, status: true },
    }),
    tx.advertiser.findUnique({ where: { userId }, select: { id: true } }),
  ]);

  const unwithdrawnCredits = new Map<string, bigint>();
  const confirmedDebits = new Map<string, bigint>();
  const confirmedCredits = new Map<string, bigint>();
  for (const row of earningsRows) {
    const currency = (row.currency ?? 'USD').toUpperCase();
    const amount = BigInt(row._sum.amountMinor ?? 0n);
    if (amount <= 0n) continue;
    if (row.entryType === 'debit') {
      if (row.status === 'confirmed') {
        confirmedDebits.set(currency, (confirmedDebits.get(currency) ?? 0n) + amount);
      }
      continue;
    }
    unwithdrawnCredits.set(currency, (unwithdrawnCredits.get(currency) ?? 0n) + amount);
    if (row.status === 'confirmed') {
      confirmedCredits.set(currency, (confirmedCredits.get(currency) ?? 0n) + amount);
    }
  }

  let hasNetRecoveryDebt = false;
  for (const [currency, debitTotal] of confirmedDebits) {
    if (debitTotal > (confirmedCredits.get(currency) ?? 0n)) {
      hasNetRecoveryDebt = true;
      break;
    }
  }
  if (hasNetRecoveryDebt || recoveryCase) {
    throw new ConflictException(
      'Account deletion is blocked while recovery debt or an open collections case remains. Resolve the outstanding balance with support first.',
    );
  }
  if (payout) {
    throw new ConflictException(
      `Account deletion is blocked while payout ${payout.id} is ${payout.status}. Wait for it to settle or cancel it first.`,
    );
  }

  // Advertiser balance/campaign preflight must be checked BEFORE forfeiting
  // any sub-threshold developer earnings so rejected erasures never mutate.
  if (advertiser) {
    const [ledgerRows, pendingRefund, heldFunds, campaign] = await Promise.all([
      tx.advertiserLedger.groupBy({
        by: ['currency', 'entryType'],
        where: {
          advertiserId: advertiser.id,
          status: 'confirmed',
          entryType: { in: ['credit', 'debit', 'refund', 'reversal'] },
        },
        _sum: { amountMinor: true },
      }),
      tx.advertiserLedger.findFirst({
        where: { advertiserId: advertiser.id, entryType: 'refund', status: 'pending' },
        select: { id: true },
      }),
      tx.advertiserLedger.findFirst({
        where: {
          advertiserId: advertiser.id,
          entryType: { in: ['credit', 'hold'] },
          status: 'held',
        },
        select: { id: true },
      }),
      tx.campaign.findFirst({
        where: { advertiserId: advertiser.id, status: { in: [...CAMPAIGN_OBLIGATION_STATUSES] } },
        select: { id: true, status: true },
      }),
    ]);

    const balances = new Map<string, bigint>();
    for (const row of ledgerRows) {
      const amount = BigInt(row._sum.amountMinor ?? 0);
      const signed = row.entryType === 'credit' || row.entryType === 'reversal' ? amount : -amount;
      balances.set(row.currency, (balances.get(row.currency) ?? 0n) + signed);
    }
    if ([...balances.values()].some((amount) => amount !== 0n) || pendingRefund || heldFunds) {
      throw new ConflictException(
        'Account deletion is blocked while funded balance, an outstanding deficit, a pending refund, or disputed funds remain. Withdraw/refund and reconcile the balance first.',
      );
    }
    if (campaign) {
      throw new ConflictException(
        `Account deletion is blocked while campaign ${campaign.id} is ${campaign.status}. Pause/archive it and complete any refund obligation first.`,
      );
    }
  }

  // Net earnings per currency (unwithdrawn credits minus confirmed offset debits).
  const netForfeitByCurrency = new Map<string, bigint>();
  let totalNetEarnings = 0n;
  for (const [currency, creditTotal] of unwithdrawnCredits) {
    const net = creditTotal - (confirmedDebits.get(currency) ?? 0n);
    if (net > 0n) {
      netForfeitByCurrency.set(currency, net);
      totalNetEarnings += net;
    }
  }

  if (totalNetEarnings > 0n) {
    if (!options.forfeitBalance) {
      throw new ConflictException(
        'Account deletion is blocked while estimated, pending, confirmed, or held earnings remain. Withdraw available funds and resolve pending or held earnings first, or set forfeitBalance=true to forfeit sub-threshold earnings below the payout minimum.',
      );
    }
    for (const [currency, amount] of netForfeitByCurrency) {
      const threshold = BigInt(payoutMinimumMinor(currency));
      if (amount > threshold) {
        throw new ConflictException(
          `Cannot forfeit balance: total ${currency} earnings (${amount} minor units) exceed the forfeit threshold (${threshold}). Withdraw available funds first.`,
        );
      }
    }

    await tx.earningsLedger.updateMany({
      where: {
        userId,
        entryType: 'credit',
        status: { in: [...EARNINGS_OBLIGATION_STATUSES] },
      },
      data: {
        status: 'reversed',
        description: 'Forfeited: GDPR account erasure',
      },
    });
    const hasConfirmedDebit = [...confirmedDebits.values()].some((v) => v > 0n);
    if (hasConfirmedDebit) {
      // Offset debits were already subtracted from `netForfeitByCurrency`;
      // retire them to `void` so no stranded negative developer balance stays behind.
      await tx.earningsLedger.updateMany({
        where: { userId, entryType: 'debit', status: 'confirmed' },
        data: { status: 'void' },
      });
    }
    for (const [currency, amount] of netForfeitByCurrency) {
      await tx.platformLedger.create({
        data: {
          entryType: 'credit',
          status: 'confirmed',
          amountMinor: amount,
          currency,
          bucket: PLATFORM_BUCKETS.FRAUD_RESERVE,
          referenceId: userId,
          idempotencyKey: `gdpr-forfeit-${userId}-${currency}`,
          description: `GDPR erasure forfeited developer balance for ${userId} (${currency})`,
        },
      });
    }
  }
}
