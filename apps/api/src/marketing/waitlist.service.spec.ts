import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../config/prisma.service';
import { CreateWaitlistDto } from './dto/waitlist.dto';
import { WaitlistService } from './waitlist.service';

function makeService(
  opts: { notifyEmail?: string; webhookUrl?: string; turnstileSecret?: string } = {},
) {
  const create = vi.fn();
  const update = vi.fn().mockResolvedValue({ id: 'wl-1' });
  const findUnique = vi.fn().mockResolvedValue(null);
  const findMany = vi.fn();
  const count = vi.fn();
  const auditLog = vi.fn().mockResolvedValue(undefined);
  const sendWaitlistConfirmation = vi.fn().mockResolvedValue({ delivered: true });
  const sendWaitlistOperatorAlert = vi.fn().mockResolvedValue({ delivered: true });
  const prisma = {
    advertiserWaitlist: { create, update, findUnique, findMany, count },
  } as unknown as PrismaService;
  const audit = { log: auditLog, logStrict: auditLog } as unknown as AuditService;
  const emailQueue = {
    sendWaitlistConfirmation,
    sendWaitlistOperatorAlert,
  };
  const config = {
    get: (key: string) =>
      key === 'WAITLIST_NOTIFY_EMAIL'
        ? opts.notifyEmail
        : key === 'WAITLIST_NOTIFY_WEBHOOK_URL'
          ? opts.webhookUrl
          : key === 'WEB_BASE_URL'
            ? 'https://ateva.example'
            : key === 'NODE_ENV'
              ? 'test'
              : key === 'TURNSTILE_SECRET_KEY'
                ? opts.turnstileSecret
                : undefined,
  };
  const service = new WaitlistService(prisma, audit, emailQueue as never, config as never);
  return {
    service,
    create,
    update,
    findUnique,
    findMany,
    count,
    auditLog,
    sendWaitlistConfirmation,
    sendWaitlistOperatorAlert,
  };
}

const BASE: CreateWaitlistDto = {
  email: 'Marketing@Example.com',
  consent: true,
};

describe('WaitlistService', () => {
  it('counts a form step on the current UTC day', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-15T23:30:00Z') });
    const upsert = vi.fn();
    const service = new WaitlistService({ waitlistFunnelDaily: { upsert } } as never, {} as never);
    await service.countStep({ step: 'view', audience: 'developer' });
    vi.useRealTimers();

    const key = { day: new Date('2026-12-15T00:00:00Z'), step: 'view', audience: 'developer' };
    expect(upsert).toHaveBeenCalledWith({
      where: { day_step_audience: key },
      create: { ...key, count: 1 },
      update: { count: { increment: 1 } },
    });
  });

  it('normalizes email to lowercase and persists consent + pseudonym', async () => {
    const { service, create, auditLog } = makeService();
    create.mockResolvedValue({ id: 'wl-1' });

    const res = await service.submit(
      { ...BASE, company: '  Acme Corp  ', country: 'us' },
      {
        ip: '1.2.3.4',
      },
    );

    expect(res).toEqual({ received: true, referralCode: expect.stringMatching(/^[\w-]{12}$/) });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          referralCode: res.referralCode,
          referredById: null,
          email: 'marketing@example.com',
          company: 'Acme Corp',
          country: 'US',
          consent: true,
        }),
      }),
    );
    // Audit trail records the row id — never the email (PII stays in one table).
    expect(auditLog).toHaveBeenCalledTimes(1);
    const entry = auditLog.mock.calls[0][0];
    expect(entry.targetType).toBe('advertiser_waitlist');
    expect(entry.targetId).toBe('wl-1');
    expect(JSON.stringify(entry.afterSnap)).not.toContain('marketing@example.com');
    expect(entry.afterSnap.hasEmail).toBe(true);
    expect(entry.afterSnap.country).toBe('US');
  });

  it('stores the developers_page source for a developer signup', async () => {
    const { service, create, auditLog } = makeService();
    create.mockResolvedValue({ id: 'wl-dev' });

    await service.submit({ ...BASE, audience: 'developer' }, {});

    expect(create.mock.calls[0][0].data.source).toBe('developers_page');
    expect(auditLog.mock.calls[0][0].afterSnap.source).toBe('developers_page');
  });

  it('defaults to the advertisers_page source when audience is omitted', async () => {
    const { service, create, auditLog } = makeService();
    create.mockResolvedValue({ id: 'wl-adv' });

    await service.submit(BASE, {});

    expect(create.mock.calls[0][0].data.source).toBe('advertisers_page');
    expect(auditLog.mock.calls[0][0].afterSnap.source).toBe('advertisers_page');
  });

  it('leaves an existing business row untouched when the same email joins as a developer', async () => {
    const { service, create, findUnique } = makeService();
    findUnique.mockResolvedValue({ id: 'wl-1', status: 'invited', consent: true });

    const res = await service.submit({ ...BASE, audience: 'developer' }, {});

    expect(res).toEqual({ received: true, alreadySignedUp: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects submissions without consent', async () => {
    const { service, create } = makeService();
    await expect(service.submit({ email: 'a@b.com', consent: false }, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects honeypot submissions as spam', async () => {
    const { service, create } = makeService();
    await expect(
      service.submit({ ...BASE, website: 'https://spam.example' }, {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('is idempotent: a duplicate email returns the existing row unchanged', async () => {
    const { service, findUnique, create } = makeService();
    findUnique.mockResolvedValue({ id: 'wl-1', status: 'invited', consent: true });

    const res = await service.submit(BASE, {});

    expect(res).toEqual({ received: true, alreadySignedUp: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('treats a concurrent duplicate-create race as a duplicate, not an error', async () => {
    const { service, findUnique, create } = makeService();
    findUnique.mockResolvedValue(null);
    const p2002 = new Error('unique violation');
    Object.assign(p2002, { code: 'P2002' });
    create.mockRejectedValue(p2002);

    const res = await service.submit(BASE, {});
    expect(res).toEqual({ received: true, alreadySignedUp: true });
  });

  it('re-raises non-duplicate create errors', async () => {
    const { service, findUnique, create } = makeService();
    findUnique.mockResolvedValue(null);
    create.mockRejectedValue(new Error('db down'));

    await expect(service.submit(BASE, {})).rejects.toThrow('db down');
  });

  it('lists for admin with bounded pagination and no ipHash', async () => {
    const { service, findMany, count } = makeService();
    findMany.mockResolvedValue([{ id: 'wl-1', email: 'a@b.com' }]);
    count.mockResolvedValue(1);

    const res = await service.listForAdmin({ status: 'pending', page: 2, limit: 50 });

    expect(res).toEqual({ rows: [{ id: 'wl-1', email: 'a@b.com' }], total: 1, page: 2, limit: 50 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'pending' },
        select: expect.not.objectContaining({ ipHash: expect.anything() }),
        skip: 50,
        take: 50,
      }),
    );
  });

  it('caps the admin listing at 100 rows per page', async () => {
    const { service, findMany, count } = makeService();
    findMany.mockResolvedValue([]);
    count.mockResolvedValue(0);

    await service.listForAdmin({ limit: 500 });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
  });

  it('stores sanitized UTM and referrer attribution and triggers confirmation + alerts without email PII', async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { service, create, sendWaitlistConfirmation, sendWaitlistOperatorAlert } = makeService({
        notifyEmail: 'ops@ateva.example',
        webhookUrl: 'https://hooks.slack.com/services/T1/B1/S1',
      });
      create.mockResolvedValue({ id: 'wl-attr' });

      await service.submit(
        {
          ...BASE,
          audience: 'developer',
          utmSource: ' hn\n',
          utmMedium: 'social',
          utmCampaign: 'beta1',
          referrer: 'https://news.ycombinator.com/item?id=123#top',
        },
        {},
      );

      expect(create.mock.calls[0][0].data).toMatchObject({
        utmSource: 'hn',
        utmMedium: 'social',
        utmCampaign: 'beta1',
        referrer: 'https://news.ycombinator.com/item',
      });
      expect(sendWaitlistConfirmation).toHaveBeenCalledWith(
        'marketing@example.com',
        'developer',
        expect.stringMatching(/^[\w-]{12}$/),
      );
      expect(sendWaitlistOperatorAlert).toHaveBeenCalledWith(
        'ops@ateva.example',
        expect.objectContaining({ audience: 'developer', utmSource: 'hn', upgraded: false }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const webhookPayload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      expect(webhookPayload).toMatchObject({
        event: 'waitlist.signup',
        audience: 'developer',
        utmSource: 'hn',
      });
      expect(JSON.stringify(webhookPayload)).not.toContain('marketing@example.com');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('upgrades a single-audience waitlist entry to both without altering status when the other form submits', async () => {
    const {
      service,
      findUnique,
      update,
      create,
      auditLog,
      sendWaitlistConfirmation,
      sendWaitlistOperatorAlert,
    } = makeService({ notifyEmail: 'ops@ateva.example' });
    findUnique.mockResolvedValue({
      id: 'wl-1',
      status: 'invited',
      consent: true,
      source: 'developers_page',
      company: null,
      country: null,
      utmSource: 'hn',
      utmMedium: null,
      utmCampaign: null,
      referrer: null,
    });

    const res = await service.submit(
      { ...BASE, audience: 'advertiser', company: 'Acme Sponsors', country: 'gb' },
      {},
    );

    expect(res).toEqual({ received: true, referralCode: expect.stringMatching(/^[\w-]{12}$/) });
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: { id: 'wl-1' },
      data: {
        source: 'both',
        company: 'Acme Sponsors',
        country: 'GB',
        referralCode: res.referralCode,
      },
    });
    expect(update.mock.calls[0][0].data.status).toBeUndefined();
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'advertiser_waitlist_upgraded',
        beforeSnap: { source: 'developers_page' },
        afterSnap: expect.objectContaining({ source: 'both', addedAudience: 'advertiser' }),
      }),
    );
    expect(sendWaitlistConfirmation).not.toHaveBeenCalled();
    expect(sendWaitlistOperatorAlert).toHaveBeenCalledWith(
      'ops@ateva.example',
      expect.objectContaining({ source: 'both', upgraded: true }),
    );
  });

  it('leaves the signup request successful even if notification delivery throws', async () => {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    try {
      const { service, create, sendWaitlistConfirmation } = makeService({
        notifyEmail: 'ops@ateva.example',
        webhookUrl: 'https://hooks.slack.com/services/T1/B1/S1',
      });
      create.mockResolvedValue({ id: 'wl-resilient' });
      sendWaitlistConfirmation.mockRejectedValue(new Error('email queue down'));

      await expect(service.submit(BASE, {})).resolves.toMatchObject({ received: true });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('credits the referrer when a signup arrives with a known referral code', async () => {
    const { service, create, findUnique, auditLog } = makeService();
    findUnique.mockImplementation(({ where }: { where: { referralCode?: string } }) =>
      Promise.resolve(where.referralCode === 'friendCode01' ? { id: 'wl-referrer' } : null),
    );
    create.mockResolvedValue({ id: 'wl-new' });

    await service.submit({ ...BASE, ref: 'friendCode01' }, {});

    expect(create.mock.calls[0][0].data.referredById).toBe('wl-referrer');
    expect(auditLog.mock.calls[0][0].afterSnap.referred).toBe(true);
  });

  it('ignores an unknown referral code instead of failing the signup', async () => {
    const { service, create } = makeService();
    create.mockResolvedValue({ id: 'wl-new' });

    await expect(service.submit({ ...BASE, ref: 'nobodyHas123' }, {})).resolves.toMatchObject({
      received: true,
    });
    expect(create.mock.calls[0][0].data.referredById).toBeNull();
  });

  it('returns the existing referral code to someone already on the list', async () => {
    const { service, findUnique, update } = makeService();
    findUnique.mockResolvedValue({
      id: 'wl-1',
      status: 'pending',
      source: 'developers_page',
      referralCode: 'myOwnCode123',
    });

    const res = await service.submit({ ...BASE, audience: 'developer' }, {});

    expect(res).toEqual({ received: true, alreadySignedUp: true, referralCode: 'myOwnCode123' });
    expect(update).not.toHaveBeenCalled();
  });

  it('filters admin listing by normalized audience source', async () => {
    const { service, findMany, count } = makeService();
    findMany.mockResolvedValue([]);
    count.mockResolvedValue(0);

    await service.listForAdmin({ source: 'developer' });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { source: { in: ['developers_page', 'both'] } } }),
    );
  });
});

describe('WaitlistService Turnstile check', () => {
  const siteverify = (body: unknown, ok = true) =>
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok, json: async () => body } as Response);

  it('skips the check when no secret is configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { service, create } = makeService();
    create.mockResolvedValue({ id: 'wl-1' });
    await expect(service.submit(BASE, {})).resolves.toMatchObject({ received: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('refuses a signup without a token once enabled', async () => {
    const { service, create } = makeService({ turnstileSecret: 'sec' });
    await expect(service.submit(BASE, {})).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('accepts a token Cloudflare verifies', async () => {
    const spy = siteverify({ success: true });
    const { service, create } = makeService({ turnstileSecret: 'sec' });
    create.mockResolvedValue({ id: 'wl-1' });
    await expect(service.submit({ ...BASE, turnstileToken: 'tok' }, {})).resolves.toMatchObject({
      received: true,
    });
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(String(init?.body)).toBe('secret=sec&response=tok');
    spy.mockRestore();
  });

  it('refuses a rejected token and fails closed when siteverify is unreachable', async () => {
    const { service, create } = makeService({ turnstileSecret: 'sec' });
    const rejected = siteverify({ success: false });
    await expect(service.submit({ ...BASE, turnstileToken: 'bad' }, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    rejected.mockRestore();
    const down = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network'));
    await expect(service.submit({ ...BASE, turnstileToken: 'tok' }, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    down.mockRestore();
    expect(create).not.toHaveBeenCalled();
  });
});
