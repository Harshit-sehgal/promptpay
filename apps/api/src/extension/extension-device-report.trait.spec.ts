import { describe, expect, it, vi } from 'vitest';

import { ExtensionDeviceReportTrait } from './extension-device-report.trait';

describe('ExtensionDeviceReportTrait.reportAd retry safety', () => {
  it('retries deterministic money compensation after report invalidation already committed', async () => {
    const report = { id: 'report-1', impressionId: 'imp-1', userId: 'user-1' };
    const impression = {
      id: 'imp-1',
      userId: 'user-1',
      deviceId: 'device-1',
      creativeId: 'creative-1',
      isBillable: true,
    };
    const prisma = {
      adImpression: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(impression)
          .mockResolvedValueOnce({ ...impression, isBillable: false }),
        update: vi.fn().mockResolvedValue({ ...impression, isBillable: false }),
      },
      adReport: {
        // compound-key findUnique replaces findFirst for
        // @@unique([impressionId, userId]); under the Prisma compound-key
        // API, the mock property is `findUnique`, not a compound-key
        // accessor. The trait code calls
        //   adReport.findUnique({ where: { ad_reports_impression_id_user_id_key: {...} } })
        // which Vitest routes to this mock fn regardless of the where shape.
        findUnique: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(report),
        findUniqueOrThrow: vi.fn().mockResolvedValue(report),
        create: vi.fn().mockResolvedValue(report),
      },
      $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    };
    const ledger = {
      reverseEarnings: vi
        .fn()
        .mockRejectedValueOnce(new Error('ledger unavailable after report commit'))
        .mockResolvedValueOnce({ reversed: 1, paidSkipped: 0 }),
    };
    const trait = new ExtensionDeviceReportTrait();
    Object.assign(trait, {
      prisma,
      ledger,
      audit: { log: vi.fn().mockResolvedValue(undefined) },
      logger: { warn: vi.fn() },
    });
    trait.enforcePrivacyOn = vi.fn();
    trait.verifyDeviceSignature = vi.fn().mockResolvedValue(true);
    const dto = {
      impressionToken: 'token-1',
      reason: 'misleading',
      signature: 'valid',
    };

    await expect(trait.reportAd('user-1', dto)).rejects.toThrow('ledger unavailable');
    await expect(trait.reportAd('user-1', dto)).resolves.toEqual(report);

    expect(prisma.adReport.create).toHaveBeenCalledTimes(1);
    expect(ledger.reverseEarnings).toHaveBeenCalledTimes(2);
    expect(ledger.reverseEarnings).toHaveBeenLastCalledWith(
      { impressionId: 'imp-1' },
      'User-reported ad: misleading',
    );
  });

  it('blocks self-service reportAd when impression earnings are locked in an in-flight processing payout', async () => {
    const impression = {
      id: 'imp-proc',
      userId: 'user-1',
      deviceId: 'device-1',
      creativeId: 'creative-1',
      isBillable: true,
    };
    const prisma = {
      adImpression: { findUnique: vi.fn().mockResolvedValue(impression), update: vi.fn() },
      adReport: { findUnique: vi.fn(), create: vi.fn() },
      payoutAllocation: { count: vi.fn().mockResolvedValue(1) },
      earningsLedger: { count: vi.fn().mockResolvedValue(0) },
      $transaction: vi.fn(),
    };
    const ledger = { reverseEarnings: vi.fn() };
    const trait = new ExtensionDeviceReportTrait();
    Object.assign(trait, {
      prisma,
      ledger,
      audit: { log: vi.fn().mockResolvedValue(undefined) },
      logger: { warn: vi.fn() },
    });
    trait.enforcePrivacyOn = vi.fn();
    trait.verifyDeviceSignature = vi.fn().mockResolvedValue(true);

    await expect(
      trait.reportAd('user-1', {
        impressionToken: 'token-1',
        reason: 'misleading',
        signature: 'valid',
      }),
    ).rejects.toThrow('in-flight payout');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(ledger.reverseEarnings).not.toHaveBeenCalled();
  });

  it('records report without auto-reversing already-paid impression earnings', async () => {
    const report = { id: 'report-paid', impressionId: 'imp-paid', userId: 'user-1' };
    const impression = {
      id: 'imp-paid',
      userId: 'user-1',
      deviceId: 'device-1',
      creativeId: 'creative-1',
      isBillable: true,
    };
    const prisma = {
      adImpression: {
        findUnique: vi.fn().mockResolvedValue(impression),
        update: vi.fn().mockResolvedValue({ ...impression, isBillable: false }),
      },
      adReport: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(report),
      },
      payoutAllocation: { count: vi.fn().mockResolvedValue(0) },
      earningsLedger: { count: vi.fn().mockResolvedValue(1) },
      $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    };
    const ledger = { reverseEarnings: vi.fn() };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const trait = new ExtensionDeviceReportTrait();
    Object.assign(trait, {
      prisma,
      ledger,
      audit,
      logger: { warn: vi.fn() },
    });
    trait.enforcePrivacyOn = vi.fn();
    trait.verifyDeviceSignature = vi.fn().mockResolvedValue(true);

    await expect(
      trait.reportAd('user-1', {
        impressionToken: 'token-1',
        reason: 'misleading',
        signature: 'valid',
      }),
    ).resolves.toEqual(report);

    expect(ledger.reverseEarnings).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'report_ad_paid_review', targetId: 'imp-paid' }),
    );
  });
});

describe('ExtensionDeviceReportTrait.assertDeviceRecoveryProof Google email handling', () => {
  it('matches Google email case-insensitively and omits raw googleEmail PII on mismatch audit', async () => {
    const auditLog = vi.fn().mockResolvedValue(undefined);
    const trait = new ExtensionDeviceReportTrait();
    Object.assign(trait, {
      prisma: {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            passwordHash: null,
            googleId: 'g-1',
            email: 'dev@example.com',
          }),
        },
      },
      googleVerifier: {
        verifyRecent: vi
          .fn()
          .mockResolvedValueOnce({
            email_verified: true,
            sub: 'g-1',
            email: '  DEV@Example.com ',
          })
          .mockResolvedValueOnce({
            email_verified: true,
            sub: 'g-1',
            email: 'attacker@evil.example',
          }),
      },
      audit: { log: auditLog },
    });

    await expect(
      trait.assertDeviceRecoveryProof('u-1', { recoveryGoogleIdToken: 'tok-ok' }, 'dev-1'),
    ).resolves.toBe('google');

    await expect(
      trait.assertDeviceRecoveryProof('u-1', { recoveryGoogleIdToken: 'tok-bad' }, 'dev-1'),
    ).rejects.toThrow('Google re-authentication failed');

    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'device_secret_recovery_rejected',
        afterSnap: {
          reason: 'google_mismatch',
          subMismatch: false,
          emailMismatch: true,
          emailVerified: true,
        },
      }),
    );
    expect(JSON.stringify(auditLog.mock.calls[0][0])).not.toContain('attacker@evil.example');
  });
});
