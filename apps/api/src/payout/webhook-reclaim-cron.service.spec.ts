import { afterEach, describe, expect, it, vi } from 'vitest';

import { WebhookReclaimCronService } from './webhook-reclaim-cron.service';

function makeMocks() {
  const prisma = {
    webhookEvent: {
      findMany: vi.fn((args: any) => {
        const statuses = args?.where?.processingStatus?.in ?? [];
        const providers = args?.where?.provider?.in ?? [];
        const lt = args?.where?.updatedAt?.lt;
        const all = (prisma.webhookEvent as any)._rows ?? [];
        return Promise.resolve(
          all.filter(
            (r: any) =>
              (providers.length === 0 || providers.includes(r.provider)) &&
              statuses.includes(r.processingStatus) &&
              (!lt || r.updatedAt < lt),
          ),
        );
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      _rows: [] as any[],
    },
  };
  // Helper to seed the rows the mock will filter on.
  (prisma.webhookEvent as any).seed = (rows: any[]) => {
    (prisma.webhookEvent as any)._rows = rows;
  };
  const eventBus = {
    dispatch: vi.fn().mockResolvedValue(undefined),
  };
  // The persisted webhookEvent row stores only a minimized payload; the reclaim
  // cron reconstructs the full event from Stripe by id (P1.12).
  const stripe = {
    isEnabled: () => true,
    getEvent: vi.fn((eventId: string) =>
      Promise.resolve({ id: eventId, type: 'checkout.session.completed', data: { object: {} } }),
    ),
  };
  return { prisma: prisma as any, eventBus: eventBus as any, stripe: stripe as any };
}

const orphanRow = (id: string, ageMs: number) => ({
  id,
  provider: 'stripe',
  eventId: `evt_${id}`,
  processingStatus: 'processing',
  payload: { id: `evt_${id}`, type: 'checkout.session.completed' },
  updatedAt: new Date(Date.now() - ageMs),
});

const dodoOrphanRow = (id: string, ageMs: number) => ({
  id,
  provider: 'dodo',
  eventId: `msg_${id}`,
  processingStatus: 'pending',
  payload: {
    event: {
      type: 'payment.succeeded',
      data: {
        payment_id: 'pay_1',
        total_amount: 1000,
        currency: 'usd',
        metadata: { advertiserId: 'adv-1' },
      },
    },
  },
  updatedAt: new Date(Date.now() - ageMs),
});

const fullEvent = (id: string) => ({
  id: `evt_${id}`,
  type: 'checkout.session.completed',
  data: { object: {} },
});

describe('WebhookReclaimCronService (A-062)', () => {
  const ORIGINAL_ENV = process.env.WEBHOOK_RECLAIM_CRON;
  const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.WEBHOOK_RECLAIM_CRON;
    else process.env.WEBHOOK_RECLAIM_CRON = ORIGINAL_ENV;
    if (ORIGINAL_NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    vi.restoreAllMocks();
  });

  it('does nothing when explicitly disabled outside production', async () => {
    process.env.NODE_ENV = 'test';
    process.env.WEBHOOK_RECLAIM_CRON = 'false';
    const { prisma, eventBus, stripe } = makeMocks();
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 0, requeued: 0 });
    expect(prisma.webhookEvent.findMany).not.toHaveBeenCalled();
    expect(eventBus.dispatch).not.toHaveBeenCalled();
  });

  it('skips Stripe rows when Stripe is unconfigured but still reclaims Dodo rows (D2)', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    (stripe as { isEnabled: () => boolean }).isEnabled = () => false;
    prisma.webhookEvent.seed([
      orphanRow('legacy-stripe', 40 * 60 * 1000),
      dodoOrphanRow('stalled-dodo', 40 * 60 * 1000),
    ]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    // The Stripe row is skipped (unconfigured); the Dodo row is re-queued from
    // its stored payload.
    expect(result).toEqual({ found: 2, requeued: 1 });
    expect(stripe.getEvent).not.toHaveBeenCalled();
    expect(eventBus.dispatch).toHaveBeenCalledWith(
      'dodo.webhook',
      expect.objectContaining({ webhookId: 'msg_stalled-dodo' }),
    );
  });

  it('re-queues a stalled Dodo row from its stored full event', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    prisma.webhookEvent.seed([dodoOrphanRow('stalled-dodo', 40 * 60 * 1000)]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 1, requeued: 1 });
    expect(eventBus.dispatch).toHaveBeenCalledWith(
      'dodo.webhook',
      expect.objectContaining({
        webhookId: 'msg_stalled-dodo',
        event: expect.objectContaining({ type: 'payment.succeeded' }),
      }),
    );
    expect(stripe.getEvent).not.toHaveBeenCalled();
  });

  it('skips a Dodo row whose stored payload has no full event', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    prisma.webhookEvent.seed([
      { ...dodoOrphanRow('no-event', 40 * 60 * 1000), payload: { id: 'msg_no-event' } },
    ]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 1, requeued: 0 });
    expect(eventBus.dispatch).not.toHaveBeenCalled();
  });

  it('is enabled by default in production when the override is absent', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.WEBHOOK_RECLAIM_CRON;
    const { prisma, eventBus, stripe } = makeMocks();
    prisma.webhookEvent.seed([orphanRow('prod', 40 * 60 * 1000)]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    await expect(service.reclaimOrphanedWebhooks()).resolves.toEqual({ found: 1, requeued: 1 });
  });

  it('re-queues orphaned rows when enabled', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    prisma.webhookEvent.seed([orphanRow('a', 40 * 60 * 1000)]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 1, requeued: 1 });
    expect(prisma.webhookEvent.findMany).toHaveBeenCalledTimes(1);
    // Row reset to 'pending' before reprocessing.
    expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'a',
          processingStatus: 'processing',
          updatedAt: expect.any(Date),
        },
        data: { processingStatus: 'pending' },
      }),
    );
    expect(stripe.getEvent).toHaveBeenCalledWith('evt_a');
    expect(eventBus.dispatch).toHaveBeenCalledWith('stripe.webhook', {
      event: fullEvent('a'),
    });
  });

  it('ignores rows younger than the orphan age threshold', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    // Updated only 5 minutes ago — within the 35-min reclaim threshold.
    prisma.webhookEvent.seed([orphanRow('b', 5 * 60 * 1000)]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 0, requeued: 0 });
    expect(eventBus.dispatch).not.toHaveBeenCalled();
  });

  it('re-queues multiple orphaned rows in one run', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    prisma.webhookEvent.seed([orphanRow('a', 40 * 60 * 1000), orphanRow('b', 50 * 60 * 1000)]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 2, requeued: 2 });
    expect(eventBus.dispatch).toHaveBeenCalledTimes(2);
  });

  it('skips rows whose payload is missing an event id', async () => {
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    const { prisma, eventBus, stripe } = makeMocks();
    prisma.webhookEvent.seed([{ ...orphanRow('bad', 40 * 60 * 1000), payload: null }]);
    const service = new WebhookReclaimCronService(prisma, eventBus, stripe);

    const result = await service.reclaimOrphanedWebhooks();

    expect(result).toEqual({ found: 1, requeued: 0 });
    expect(stripe.getEvent).not.toHaveBeenCalled();
    expect(eventBus.dispatch).not.toHaveBeenCalled();
  });

  it('does not schedule timer onApplicationBootstrap when DISABLE_BACKGROUND_JOBS=true', () => {
    const prevDisable = process.env.DISABLE_BACKGROUND_JOBS;
    process.env.DISABLE_BACKGROUND_JOBS = 'true';
    process.env.WEBHOOK_RECLAIM_CRON = 'true';
    try {
      const { prisma, eventBus, stripe } = makeMocks();
      const service = new WebhookReclaimCronService(prisma, eventBus, stripe);
      const spy = vi.spyOn(service, 'reclaimOrphanedWebhooks');
      service.onApplicationBootstrap();
      expect(spy).not.toHaveBeenCalled();
      expect(prisma.webhookEvent.findMany).not.toHaveBeenCalled();
    } finally {
      if (prevDisable === undefined) delete process.env.DISABLE_BACKGROUND_JOBS;
      else process.env.DISABLE_BACKGROUND_JOBS = prevDisable;
    }
  });
});
