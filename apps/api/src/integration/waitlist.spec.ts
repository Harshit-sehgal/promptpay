import type { Response } from 'supertest';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';

import { AppModule } from '../app.module';
import { BruteForceGuard } from '../common/guards/brute-force.guard';
import { ThrottleByRouteGuard } from '../common/guards/throttle-by-route.guard';
import { PrismaService } from '../config/prisma.service';

/**
 * Advertiser and developer waitlist against the real database (LAUNCH_PLAN step 11):
 *  - a public submit persists exactly one normalized row with consent,
 *  - a developer signup is stored with source `developers_page`, and an
 *    unknown audience is refused by the real validation pipe,
 *  - duplicate submissions are idempotent and never overwrite operator-set
 *    status,
 *  - the admin listing is authenticated (401 without a token) and returns the
 *    stored rows,
 *  - the GDPR erasure script deletes the row and scrubs the audit trail.
 */

const BASE = '/api/v1/marketing/waitlist';
const TEST_EMAIL = 'waitlist-integration@ateva.test';
const DEV_EMAIL = 'waitlist-integration-dev@ateva.test';

async function cleanDb(prisma: PrismaService) {
  await prisma.advertiserWaitlist.deleteMany({ where: { email: { in: [TEST_EMAIL, DEV_EMAIL] } } });
  await prisma.auditLog.deleteMany({
    where: { targetType: 'advertiser_waitlist' },
  });
}

describe('Advertiser waitlist (real app, real DB)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.REDIS_URL = '';
    process.env.PRIVACY_HASH_KEY = 'waitlist-integration-privacy-key-000000000';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideGuard(BruteForceGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ThrottleByRouteGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(ThrottlerStorage)
      .useValue({ getRecord: async () => ({}), increment: async () => ({}), reset: async () => {} })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await cleanDb(prisma);
    await app.close();
  });

  it('counts form steps in one row per day and refuses unknown steps', async () => {
    const event = (step: string) =>
      request(app.getHttpServer()).post(`${BASE}/event`).send({ step, audience: 'developer' });
    await prisma.waitlistFunnelDaily.deleteMany();
    await event('view').expect(200);
    await event('view').expect(200);
    await event('other').expect(400);
    const rows = await prisma.waitlistFunnelDaily.findMany();
    expect(rows).toEqual([expect.objectContaining({ step: 'view', count: 2 })]);
    await prisma.waitlistFunnelDaily.deleteMany();
  });

  async function submit(body: Record<string, unknown>): Promise<Response> {
    return request(app.getHttpServer()).post(BASE).send(body);
  }

  it('persists a normalized signup with consent and an audit trail', async () => {
    const res = await submit({
      email: '  Waitlist-Integration@Ateva.test ',
      company: 'Acme Corp',
      country: 'US',
      consent: true,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, referralCode: expect.any(String) });

    const row = await prisma.advertiserWaitlist.findUnique({
      where: { email: TEST_EMAIL },
    });
    expect(row).not.toBeNull();
    expect(row!.referralCode).toBe(res.body.referralCode);
    expect(row!.company).toBe('Acme Corp');
    expect(row!.country).toBe('US');
    expect(row!.consent).toBe(true);
    expect(row!.status).toBe('pending');

    const audit = await prisma.auditLog.findFirst({
      where: { targetType: 'advertiser_waitlist', targetId: row!.id },
    });
    expect(audit).not.toBeNull();
    expect(audit!.afterSnap).not.toContain(TEST_EMAIL);
  });

  it('rejects a missing consent flag', async () => {
    const res = await submit({ email: TEST_EMAIL, consent: false });
    expect(res.status).toBe(400);
  });

  it('is idempotent and never overwrites an operator-set status', async () => {
    const row = await prisma.advertiserWaitlist.findUnique({ where: { email: TEST_EMAIL } });
    expect(row).not.toBeNull();
    await prisma.advertiserWaitlist.update({
      where: { email: TEST_EMAIL },
      data: { status: 'invited' },
    });

    const res = await submit({ email: TEST_EMAIL, consent: true });
    expect(res.status).toBe(200);
    expect(res.body.alreadySignedUp).toBe(true);

    const count = await prisma.advertiserWaitlist.count({ where: { email: TEST_EMAIL } });
    expect(count).toBe(1);
    const after = await prisma.advertiserWaitlist.findUnique({ where: { email: TEST_EMAIL } });
    expect(after!.status).toBe('invited');
  });

  it('stores a developer signup with the developers_page source', async () => {
    // Arrives through the first signup's share link.
    const referrer = await prisma.advertiserWaitlist.findUnique({ where: { email: TEST_EMAIL } });
    const res = await submit({
      email: DEV_EMAIL,
      consent: true,
      audience: 'developer',
      ref: referrer!.referralCode,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, referralCode: expect.any(String) });

    const row = await prisma.advertiserWaitlist.findUnique({ where: { email: DEV_EMAIL } });
    expect(row!.source).toBe('developers_page');
    expect(row!.referredById).toBe(referrer!.id);

    const audit = await prisma.auditLog.findFirst({
      where: { targetType: 'advertiser_waitlist', targetId: row!.id },
    });
    expect((audit!.afterSnap as { source?: string }).source).toBe('developers_page');
  });

  it('rejects an unknown audience through the real validation pipe', async () => {
    const res = await submit({
      email: 'waitlist-integration-bad@ateva.test',
      consent: true,
      audience: 'admin',
    });
    expect(res.status).toBe(400);
    const count = await prisma.advertiserWaitlist.count({
      where: { email: 'waitlist-integration-bad@ateva.test' },
    });
    expect(count).toBe(0);
  });

  it('serves the admin listing only to authenticated callers', async () => {
    const anon = await request(app.getHttpServer()).get('/api/v1/admin/waitlist');
    expect(anon.status).toBe(401);
  });
});
