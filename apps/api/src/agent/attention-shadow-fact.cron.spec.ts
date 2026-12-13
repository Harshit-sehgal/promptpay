import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/prisma.service', () => ({ PrismaService: class {} }));
vi.mock('./attention-shadow-fact.service', () => ({ AttentionShadowFactService: class {} }));

import { AttentionShadowFactCron } from './attention-shadow-fact.cron';

const originalEnvironmentKind = process.env.ATEVA_ENVIRONMENT_KIND;
const originalPseudonymKey = process.env.ATTENTION_SHADOW_PSEUDONYM_KEY;
const originalInterval = process.env.ATTENTION_SHADOW_FACT_INTERVAL_MS;

const newSession = {
  id: 'session-new',
  userId: 'user-1',
  deviceId: '11111111-1111-4111-8111-111111111111',
  provider: 'claude_code',
  integrationMode: 'native_hook',
  startedAt: new Date('2026-08-31T00:00:00.000Z'),
  endedAt: new Date('2026-08-31T00:00:02.000Z'),
};

afterEach(() => {
  restoreEnvironment('ATEVA_ENVIRONMENT_KIND', originalEnvironmentKind);
  restoreEnvironment('ATTENTION_SHADOW_PSEUDONYM_KEY', originalPseudonymKey);
  restoreEnvironment('ATTENTION_SHADOW_FACT_INTERVAL_MS', originalInterval);
});

describe('AttentionShadowFactCron', () => {
  it('excludes materialized sessions before applying the bounded batch', async () => {
    process.env.ATEVA_ENVIRONMENT_KIND = 'test';
    process.env.ATTENTION_SHADOW_PSEUDONYM_KEY = ['shadow-fact', 'fixture'].join('-');

    const findManySessions = vi.fn(
      (args: { where: { shadowFact?: null; policyAssignment?: { isNot: null } } }) => {
        expect(args.where.shadowFact).toBeNull();
        expect(args.where.policyAssignment).toEqual({ isNot: null });
        // Model the database relation filter: an older materialized session is
        // present, but it must not consume the batch ahead of this new session.
        return Promise.resolve([newSession]);
      },
    );
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ key: 'attention-shadow-fact' }]),
      agentSession: { findMany: findManySessions },
      attentionSessionFact: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      attentionSessionPolicyAssignment: {
        findUnique: vi.fn().mockResolvedValue({
          policy: {
            version: 1,
            status: 'shadow',
            alphaPpm: 500_000n,
            passiveCapRatioPpm: 1_000_000n,
            passiveSessionCapMs: 60_000,
            minimumQualifiedMs: 1_000,
          },
        }),
      },
      agentLifecycleEvent: {
        findMany: vi.fn().mockResolvedValue([
          {
            schemaVersion: 1,
            eventId: '11111111-1111-4111-8111-111111111111',
            idempotencyKey: ['idempotency', 'fixture'].join('-'),
            environmentId: 'test-1',
            eventType: 'surface.visible',
            sourceType: 'observed',
            confidence: 1,
            occurredAt: new Date('2026-08-31T00:00:00.000Z'),
            sequence: 1,
            correlationId: 'correlation-1',
            causationId: null,
            adapterVersion: 'test',
            clientVersion: 'test',
            metadata: {},
          },
        ]),
      },
    };
    const facts = {
      persist: vi.fn().mockResolvedValue({ status: 'created' }),
    };

    const cron = new AttentionShadowFactCron(prisma as never, facts as never);
    const result = await cron.tick();

    expect(result).toMatchObject({
      scanned: 1,
      created: 1,
      duplicates: 0,
      skipped: 0,
      errors: 0,
      financialSideEffects: false,
    });
    expect(facts.persist).toHaveBeenCalledWith('session-new', expect.anything());
    expect(cron.getStatus()).toMatchObject({
      configured: true,
      enabled: false,
      running: false,
      lastRunStatus: 'completed',
      lastResult: result,
    });
  });

  it('waits for session finality before freezing an immutable fact', async () => {
    process.env.ATEVA_ENVIRONMENT_KIND = 'test';
    process.env.ATTENTION_SHADOW_PSEUDONYM_KEY = ['shadow-fact', 'fixture'].join('-');

    const findManySessions = vi.fn((args: { where: { endedAt?: { lte?: Date } } }) => {
      // The watermark must be part of the selection itself: a session becomes
      // eligible only once its end is older than the protocol's late-arrival
      // bound, because until then ingestion can still accept earlier-in-session
      // events that a frozen fact would permanently miss.
      const lte = args.where.endedAt?.lte;
      expect(lte).toBeInstanceOf(Date);
      expect(lte?.getTime()).toBeLessThanOrEqual(Date.now() - 7 * 24 * 60 * 60 * 1_000);
      return Promise.resolve([]);
    });
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ key: 'attention-shadow-fact' }]),
      agentSession: { findMany: findManySessions },
      attentionSessionFact: { findUnique: vi.fn() },
      attentionSessionPolicyAssignment: { findUnique: vi.fn() },
      agentLifecycleEvent: { findMany: vi.fn() },
    };

    const cron = new AttentionShadowFactCron(prisma as never, { persist: vi.fn() } as never);
    const result = await cron.tick();

    expect(result).toMatchObject({ scanned: 0, created: 0, financialSideEffects: false });
    expect(findManySessions).toHaveBeenCalledTimes(1);
  });

  it('skips tick when another replica holds the cron lease', async () => {
    process.env.ATEVA_ENVIRONMENT_KIND = 'test';
    process.env.ATTENTION_SHADOW_PSEUDONYM_KEY = ['shadow-fact', 'fixture'].join('-');

    const findManySessions = vi.fn();
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      agentSession: { findMany: findManySessions },
    };

    const cron = new AttentionShadowFactCron(prisma as never, { persist: vi.fn() } as never);
    const result = await cron.tick();

    expect(result).toMatchObject({ scanned: 0, created: 0, financialSideEffects: false });
    expect(findManySessions).not.toHaveBeenCalled();
    expect(cron.getStatus().lastRunStatus).toBe('never');
  });
});

describe('AttentionShadowFactCron interval configuration', () => {
  function intervalMs(): number {
    return (
      new AttentionShadowFactCron({} as never, {} as never) as unknown as { intervalMs: number }
    ).intervalMs;
  }

  it('uses the existing 15-minute default when unset or malformed', () => {
    delete process.env.ATTENTION_SHADOW_FACT_INTERVAL_MS;
    expect(intervalMs()).toBe(15 * 60 * 1000);

    process.env.ATTENTION_SHADOW_FACT_INTERVAL_MS = 'not-a-number';
    expect(intervalMs()).toBe(15 * 60 * 1000);
  });

  it('keeps direct cron construction within the validated bounds', () => {
    process.env.ATTENTION_SHADOW_FACT_INTERVAL_MS = '59999';
    expect(intervalMs()).toBe(60 * 1000);

    process.env.ATTENTION_SHADOW_FACT_INTERVAL_MS = '86400001';
    expect(intervalMs()).toBe(24 * 60 * 60 * 1000);
  });

  it('uses a valid configured interval', () => {
    process.env.ATTENTION_SHADOW_FACT_INTERVAL_MS = '60000';
    expect(intervalMs()).toBe(60 * 1000);
  });
});

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
