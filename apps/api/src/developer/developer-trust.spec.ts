import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DeveloperService } from './developer.service';

// One trust score everywhere: the dashboard and the trust page must show the
// same number, and the trust page's factors must add up to that number.
describe('DeveloperService trust score consistency', () => {
  const prisma = {
    user: { findUnique: vi.fn() },
    trustScore: { findUnique: vi.fn() },
    fraudFlag: { findMany: vi.fn() },
  };
  const fraud = { computeTrustScore: vi.fn() };
  let service: DeveloperService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new DeveloperService(prisma as any, fraud as any, {} as any, {} as any, {} as any);
  });

  it('recomputes the score before the dashboard reads it, as the trust page does', async () => {
    const order: string[] = [];
    fraud.computeTrustScore.mockImplementation(async () => {
      order.push('compute');
      return 57;
    });
    prisma.user.findUnique.mockImplementation(async () => {
      order.push('read-user');
      return { trustLevel: 'normal', status: 'active', role: 'developer' };
    });
    vi.spyOn(service, 'getEarningsSummary').mockResolvedValue({} as any);
    vi.spyOn(service as any, 'ensureSettings').mockResolvedValue({});

    const res = await service.getDashboard('dev-1');

    expect(fraud.computeTrustScore).toHaveBeenCalledWith('dev-1');
    expect(order).toEqual(['compute', 'read-user']);
    expect(res.trustScore).toBe(57);
    expect(res.payoutHoldStatus.isHeld).toBe(false);
  });

  it('reports fraud penalties as a deduction, so the factors sum to the score', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'developer' });
    fraud.computeTrustScore.mockResolvedValue(45);
    prisma.trustScore.findUnique.mockResolvedValue({
      score: 45,
      level: 'low_trust',
      accountAgePoints: 0,
      emailVerifiedPts: 10,
      githubVerifiedPts: 0,
      googleVerifiedPts: 0,
      deviceConsistPts: 0,
      activityPatternPts: 0,
      payoutHistoryPts: 0,
      fraudPenaltyPts: 5,
    });
    prisma.fraudFlag.findMany.mockResolvedValue([]);

    const res = await service.getTrust('dev-1');
    const fraudRow = res.factors.find((f) => f.key === 'fraud_record');

    expect(fraudRow).toMatchObject({ points: -5, maxPoints: 0 });
    expect(res.factors.reduce((sum, f) => sum + f.points, 0)).toBe(res.score);
  });
});
