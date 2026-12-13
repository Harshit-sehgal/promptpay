import * as bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';

import { DeveloperService } from './developer.service';

const mockPrisma = {
  user: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  session: {
    updateMany: vi.fn(),
  },
  apiKey: {
    updateMany: vi.fn(),
  },
  earningsLedger: {
    findMany: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
    aggregate: vi.fn(),
    findFirst: vi.fn(),
  },
  recoveryDebtCase: { findFirst: vi.fn() },
  adImpression: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  adClick: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  payoutRequest: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
  },
  consent: {
    findMany: vi.fn(),
  },
  advertiser: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  advertiserLedger: {
    groupBy: vi.fn(),
    findFirst: vi.fn(),
  },
  campaign: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  device: { findMany: vi.fn() },
  deviceRecoveryToken: { updateMany: vi.fn() },
  payoutAccount: { updateMany: vi.fn() },
  userSettings: { updateMany: vi.fn() },
  waitStateEvent: { updateMany: vi.fn() },
  adReport: { updateMany: vi.fn() },
  auditLog: { updateMany: vi.fn() },
  auditOutbox: { updateMany: vi.fn() },
  emailQueue: { deleteMany: vi.fn() },
  personNote: { deleteMany: vi.fn() },
  personTag: { deleteMany: vi.fn() },
  $executeRaw: vi.fn(),
  $transaction: vi.fn(async (arg: any) =>
    typeof arg === 'function' ? arg(mockPrisma) : Promise.all(arg),
  ),
};

const mockFraud = {} as any;
const mockAudit = {
  log: vi.fn().mockResolvedValue(undefined),
  logStrict: vi.fn().mockResolvedValue(undefined),
} as any;
const mockGoogleVerifier = {
  verify: vi.fn(),
  verifyRecent: vi.fn(),
} as any;
const mockEmail = {
  sendAccountDeleted: vi.fn().mockResolvedValue(undefined),
} as any;

describe('DeveloperService', () => {
  let service: DeveloperService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.user.update.mockResolvedValue({ id: 'user_123', status: 'deleted' });
    mockPrisma.session.updateMany.mockResolvedValue({ count: 2 });
    mockPrisma.apiKey.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.earningsLedger.aggregate.mockResolvedValue({ _sum: { amountMinor: 0n } });
    mockPrisma.earningsLedger.groupBy.mockResolvedValue([]);
    mockPrisma.earningsLedger.findFirst.mockResolvedValue(null);
    mockPrisma.recoveryDebtCase.findFirst.mockResolvedValue(null);
    mockPrisma.payoutRequest.findFirst.mockResolvedValue(null);
    mockPrisma.advertiser.findUnique.mockResolvedValue(null);
    mockPrisma.advertiserLedger.groupBy.mockResolvedValue([]);
    mockPrisma.advertiserLedger.findFirst.mockResolvedValue(null);
    mockPrisma.campaign.findFirst.mockResolvedValue(null);
    mockPrisma.campaign.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.device.findMany.mockResolvedValue([]);
    mockPrisma.deviceRecoveryToken.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.payoutAccount.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.userSettings.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.waitStateEvent.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.adImpression.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.adClick.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.adReport.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.auditLog.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.auditOutbox.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.emailQueue.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.personNote.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.personTag.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.$executeRaw.mockResolvedValue(1);
    service = new DeveloperService(
      mockPrisma as any,
      mockFraud,
      mockAudit,
      mockGoogleVerifier,
      mockEmail,
    );
  });

  describe('getDeviceSummary (A-090)', () => {
    const DEVELOPER = { id: 'user_123', role: 'developer' };

    it('never selects the per-device signing secret or fingerprint', async () => {
      // The dashboard onboarding panel is an authenticated *read* surface. If
      // this select ever widens to `eventSecret`, any XSS or logging mistake on
      // the dashboard leaks the key that signs device events — which would let
      // an attacker forge wait states. `fingerprintHash` is a cross-account
      // correlation handle reserved for fraud review. Assert the select shape
      // directly so a future convenience edit cannot quietly add them.
      mockPrisma.user.findUnique.mockResolvedValue(DEVELOPER);
      mockPrisma.device.findMany.mockResolvedValue([]);

      await service.getDeviceSummary('user_123');

      const select = mockPrisma.device.findMany.mock.calls[0][0].select;
      expect(select.eventSecret).toBeUndefined();
      expect(select.publicKey).toBeUndefined();
      expect(select.fingerprintHash).toBeUndefined();
      expect(select).toMatchObject({ id: true, toolType: true, lastSeenAt: true });
    });

    it('scopes the query to the calling developer and caps the result set', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(DEVELOPER);
      mockPrisma.device.findMany.mockResolvedValue([]);

      await service.getDeviceSummary('user_123');

      const args = mockPrisma.device.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ userId: 'user_123' });
      expect(args.take).toBe(25);
    });

    it('reports no connected device for a fresh account', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(DEVELOPER);
      mockPrisma.device.findMany.mockResolvedValue([]);

      await expect(service.getDeviceSummary('user_123')).resolves.toEqual({
        deviceCount: 0,
        hasConnectedDevice: false,
        lastSeenAt: null,
        devices: [],
      });
    });

    it('summarises connected devices newest-first', async () => {
      const newest = new Date('2026-08-07T10:00:00Z');
      mockPrisma.user.findUnique.mockResolvedValue(DEVELOPER);
      mockPrisma.device.findMany.mockResolvedValue([
        { id: 'dev_1', toolType: 'vscode', lastSeenAt: newest },
        { id: 'dev_2', toolType: 'claude_code', lastSeenAt: new Date('2026-08-01T10:00:00Z') },
      ]);

      const result = await service.getDeviceSummary('user_123');

      expect(result.deviceCount).toBe(2);
      expect(result.hasConnectedDevice).toBe(true);
      expect(result.lastSeenAt).toBe(newest);
      expect(mockPrisma.device.findMany.mock.calls[0][0].orderBy).toEqual({ lastSeenAt: 'desc' });
    });

    it('refuses a non-developer account', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'user_9', role: 'advertiser' });
      await expect(service.getDeviceSummary('user_9')).rejects.toThrow('Not a developer account');
    });

    it('refuses an unknown user', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);
      await expect(service.getDeviceSummary('nope')).rejects.toThrow('User not found');
    });
  });

  describe('deleteAccount', () => {
    it('requires explicit confirmation before self-service deletion', async () => {
      await expect(service.deleteAccount('user_123')).rejects.toThrow(
        'Account deletion requires explicit confirmation',
      );
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('requires the current password for password-backed self-service deletion', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user_123',
        email: 'dev@test.com',
        passwordHash: await bcrypt.hash('correct-password', 12),
        googleId: null,
      });

      await expect(
        service.deleteAccount('user_123', {
          confirmation: 'DELETE_MY_ACCOUNT',
          currentPassword: 'wrong-password',
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'delete_account_reauth_failed',
          afterSnap: { reason: 'bad_password' },
        }),
      );
    });

    it('deletes a password-backed account after current-password step-up', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user_123',
        email: 'dev@test.com',
        passwordHash: await bcrypt.hash('correct-password', 12),
        googleId: null,
      });

      await service.deleteAccount('user_123', {
        confirmation: 'DELETE_MY_ACCOUNT',
        currentPassword: 'correct-password',
      });

      expect(mockPrisma.user.update).toHaveBeenCalled();
      expect(mockAudit.logStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'user_123',
          actorRole: 'developer',
          action: 'delete_account',
        }),
        expect.anything(),
      );
    });

    it('deletes a Google-linked passwordless account after matching Google re-authentication', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user_123',
        email: 'google@test.com',
        passwordHash: null,
        googleId: 'google-sub-123',
      });
      mockGoogleVerifier.verifyRecent.mockResolvedValue({
        sub: 'google-sub-123',
        email: 'google@test.com',
        email_verified: true,
      });

      await service.deleteAccount('user_123', {
        confirmation: 'DELETE_MY_ACCOUNT',
        googleIdToken: 'google-token',
      });

      expect(mockGoogleVerifier.verifyRecent).toHaveBeenCalledWith('google-token');
      expect(mockPrisma.user.update).toHaveBeenCalled();
    });

    it('anonymizes identity fields, clears MFA secrets, revokes credentials, and logs the supplied actor', async () => {
      await service.deleteAccount('user_123', {
        auditActor: {
          actorId: 'admin_123',
          actorRole: 'admin',
          action: 'admin_erased_user',
        },
      });

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user_123' },
        data: expect.objectContaining({
          status: 'deleted',
          email: 'deleted-user_123@example.invalid',
          passwordHash: null,
          googleId: null,
          githubId: null,
          googleVerified: false,
          githubVerified: false,
          emailVerified: false,
          twoFactorEnabled: false,
          twoFactorSecret: null,
          name: null,
          referralCode: null,
          country: null,
        }),
      });
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user_123' },
        data: { revoked: true, deviceHash: null, ipHash: null },
      });
      expect(mockPrisma.apiKey.updateMany).toHaveBeenCalledWith({
        where: { OR: [{ ownerId: 'user_123' }] },
        data: { isActive: false },
      });
      expect(mockAudit.logStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'admin_123',
          actorRole: 'admin',
          action: 'admin_erased_user',
          targetType: 'user',
          targetId: 'user_123',
        }),
        expect.anything(),
      );
    });

    it('blocks deletion while developer earnings remain claimable', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user_123',
        email: 'dev@test.com',
        passwordHash: await bcrypt.hash('correct-password', 12),
        googleId: null,
        status: 'active',
      });
      mockPrisma.earningsLedger.groupBy.mockResolvedValueOnce([
        { currency: 'USD', entryType: 'credit', status: 'confirmed', _sum: { amountMinor: 100n } },
      ]);

      await expect(
        service.deleteAccount('user_123', {
          confirmation: 'DELETE_MY_ACCOUNT',
          currentPassword: 'correct-password',
        }),
      ).rejects.toThrow(/earnings remain/);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('exportData', () => {
    it('adds explicit truncation metadata for capped high-volume collections', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'user_123', email: 'dev@test.com' });
      mockPrisma.earningsLedger.findMany.mockResolvedValue(
        Array.from({ length: 10001 }, (_, i) => ({ id: `earn_${i}` })),
      );
      mockPrisma.adImpression.findMany.mockResolvedValue(
        Array.from({ length: 1001 }, (_, i) => ({ id: `imp_${i}` })),
      );
      mockPrisma.adClick.findMany.mockResolvedValue([{ id: 'click_1' }]);
      mockPrisma.payoutRequest.findMany.mockResolvedValue(
        Array.from({ length: 1001 }, (_, i) => ({ id: `payout_${i}` })),
      );
      mockPrisma.consent.findMany.mockResolvedValue(
        Array.from({ length: 1001 }, (_, i) => ({ id: `consent_${i}` })),
      );

      const exported = await service.exportData('user_123');

      expect(mockPrisma.earningsLedger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 10001 }),
      );
      expect(mockPrisma.adImpression.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 1001, orderBy: { createdAt: 'desc' } }),
      );
      expect(mockPrisma.consent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 1001, orderBy: { createdAt: 'desc' } }),
      );
      expect(exported.earnings).toHaveLength(10000);
      expect(exported.impressions).toHaveLength(1000);
      expect(exported.clicks).toHaveLength(1);
      expect(exported.payouts).toHaveLength(1000);
      expect(exported.consent).toHaveLength(1000);
      expect(exported.exportMeta).toMatchObject({
        exportType: 'self_service_recent_activity',
        complete: false,
        truncated: true,
        collections: {
          earnings: { limit: 10000, returned: 10000, truncated: true },
          impressions: { limit: 1000, returned: 1000, truncated: true },
          clicks: { limit: 1000, returned: 1, truncated: false },
          payouts: { limit: 1000, returned: 1000, truncated: true },
          consent: { limit: 1000, returned: 1000, truncated: true },
        },
      });
      expect(exported.exportMeta.generatedAt).toEqual(expect.any(String));
    });
  });

  describe('getEarnings date range', () => {
    it('includes the whole end day when to is a plain date', async () => {
      mockPrisma.earningsLedger.findMany.mockResolvedValue([]);
      mockPrisma.earningsLedger.count.mockResolvedValue(0);
      await service.getEarnings('user_123', { from: '2026-12-01', to: '2026-12-08' });
      expect(mockPrisma.earningsLedger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: { gte: new Date('2026-12-01'), lt: new Date('2026-12-09T00:00:00.000Z') },
          }),
        }),
      );
    });
  });

  describe('getEarningsSummary', () => {
    it('aggregates ledger totals in the database instead of loading every row', async () => {
      mockPrisma.earningsLedger.groupBy.mockResolvedValue([]); // second call for allocations returns empty

      // Override only the first groupBy call (the main summary aggregation)
      // with a mockImplementation that returns the right data on the first
      // invocation and the empty allocation result on the second.
      let groupByCalls = 0;
      mockPrisma.earningsLedger.groupBy.mockImplementation(async () => {
        groupByCalls++;
        if (groupByCalls === 1) {
          return [
            {
              status: 'estimated',
              entryType: 'credit',
              currency: 'USD',
              _sum: { amountMinor: 125n },
            },
            {
              status: 'confirmed',
              entryType: 'credit',
              currency: 'USD',
              _sum: { amountMinor: 1000n },
            },
            {
              status: 'confirmed',
              entryType: 'debit',
              currency: 'USD',
              _sum: { amountMinor: 250n },
            },
            {
              status: 'held',
              entryType: 'credit',
              currency: 'EUR',
              _sum: { amountMinor: 300n },
            },
          ];
        }
        return [];
      });

      const summary = await service.getEarningsSummary('user_123');

      expect(mockPrisma.earningsLedger.groupBy).toHaveBeenCalled();
      expect(mockPrisma.earningsLedger.findMany).not.toHaveBeenCalled();
      expect(summary.estimatedEarnings).toBe(125n);
      expect(summary.confirmedEarnings).toBe(750n);
      expect(summary.availableForPayoutMinor).toBe(750n);
      // The scalar uses the deterministic primaryCurrency contract (first
      // positive-balance currency in ascending ISO-4217 code order), not a
      // cross-currency magnitude comparison. With USD 875 and EUR 300, EUR is
      // the primary currency → lifetime scalar is EUR's 300n. The authoritative
      // per-currency totals live in lifetimeEarningsByCurrency.
      expect(summary.lifetimeEarningsByCurrency).toEqual({ USD: 875n, EUR: 300n });
      expect(summary.lifetimeEarnings).toBe(300n);
      expect(summary.heldEarningsByCurrency).toEqual({ EUR: 300n });
    });

    it('populates reversedEarnings scalar and excludes void credits/debits from lifetime and recoveryDebt', async () => {
      mockPrisma.earningsLedger.groupBy.mockResolvedValueOnce([
        { status: 'reversed', entryType: 'credit', currency: 'USD', _sum: { amountMinor: 400n } },
        { status: 'void', entryType: 'credit', currency: 'USD', _sum: { amountMinor: 999n } },
        { status: 'void', entryType: 'debit', currency: 'USD', _sum: { amountMinor: 500n } },
        { status: 'confirmed', entryType: 'debit', currency: 'USD', _sum: { amountMinor: 150n } },
      ]);

      const summary = await service.getEarningsSummary('user_123');

      expect(summary.reversedEarnings).toBe(400n);
      expect(summary.reversedEarningsByCurrency).toEqual({ USD: 400n });
      expect(summary.recoveryDebtMinor).toBe(150n);
      expect(summary.recoveryDebtByCurrency).toEqual({ USD: 150n });
      expect(summary.lifetimeEarnings).toBe(0n);
    });
  });
});
