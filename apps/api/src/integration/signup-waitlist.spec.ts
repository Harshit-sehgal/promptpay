import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';

import { AppModule } from '../app.module';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { PrismaExceptionFilter } from '../common/filters/prisma-exception.filter';
import { BruteForceGuard } from '../common/guards/brute-force.guard';
import { ThrottleByRouteGuard } from '../common/guards/throttle-by-route.guard';
import { PrismaService } from '../config/prisma.service';
import {
  RUNTIME_CONFIG_KEYS,
  RuntimeConfigService,
} from '../runtime-config/runtime-config.service';

/**
 * Waitlist-only signups against the real app and database:
 *  - with the switch closed, no new account can be created by email, and the
 *    refusal is the same for known and unknown emails (no existence oracle),
 *  - an email an admin marked `invited` is mailed a signed link; only that link
 *    creates the (already verified) account and marks the invite `onboarded`,
 *  - `pending` and `declined` entries stay out,
 *  - existing accounts still sign in,
 *  - `/auth/config` reports the mode, and an operator can reopen signups at
 *    runtime without a restart,
 *  - two simultaneous signups for one invite create exactly one account.
 */

const STRANGER = 'signup-waitlist-stranger@ateva.test';
const PENDING = 'signup-waitlist-pending@ateva.test';
const DECLINED = 'signup-waitlist-declined@ateva.test';
const INVITED = 'signup-waitlist-invited@ateva.test';
const RACE = 'signup-waitlist-race@ateva.test';
const EXISTING = 'signup-waitlist-existing@ateva.test';
const OTHER_INVITED = 'signup-waitlist-other-invited@ateva.test';
const ALL = [STRANGER, PENDING, DECLINED, INVITED, RACE, EXISTING, OTHER_INVITED];
const PASSWORD = 'Ateva-Fixture-Pass9!';

function body(email: string) {
  return {
    email,
    password: PASSWORD,
    role: 'developer',
    ageConfirmed: true,
    termsAccepted: true,
  };
}

describe('Waitlist-only signups (real app, real DB)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let runtimeConfig: RuntimeConfigService;

  async function clean() {
    const users = await prisma.user.findMany({
      where: { email: { in: ALL } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length) {
      // Children first; the schema cascades most of these, this is belt and braces.
      await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.advertiserWaitlist.deleteMany({ where: { email: { in: ALL } } });
  }

  async function setOpen(open: boolean) {
    await runtimeConfig.setBoolean(RUNTIME_CONFIG_KEYS.AUTH_SIGNUPS_OPEN, open, 'integration');
  }

  async function waitlist(email: string, status: 'pending' | 'invited' | 'declined') {
    await prisma.advertiserWaitlist.upsert({
      where: { email },
      create: { email, consent: true, source: 'developers_page', status },
      update: { status },
    });
  }

  function signup(email: string, inviteToken?: string) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/signup')
      .send({ ...body(email), ...(inviteToken ? { inviteToken } : {}) });
  }

  /** The link the API mails an invited inbox (exposed in the body under NODE_ENV=test). */
  async function mailedInviteToken(email: string): Promise<string> {
    const res = await signup(email).expect(202);
    expect(res.body).toMatchObject({ inviteEmailSent: true, code: 'INVITE_EMAIL_SENT' });
    expect(res.body).not.toHaveProperty('accessToken');
    expect(typeof res.body.inviteToken).toBe('string');
    return res.body.inviteToken as string;
  }

  beforeAll(async () => {
    process.env.REDIS_URL = '';
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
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
    // The same error envelope as main.ts: clients branch on the `code` this
    // filter forwards, so the spec must see what production returns.
    app.useGlobalFilters(new HttpExceptionFilter(), new PrismaExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    runtimeConfig = app.get(RuntimeConfigService);
    await clean();
  });

  beforeEach(async () => {
    await setOpen(false);
  });

  afterAll(async () => {
    await clean();
    await prisma.systemSetting.deleteMany({
      where: {
        scope: RUNTIME_CONFIG_KEYS.AUTH_SIGNUPS_OPEN.scope,
        target: RUNTIME_CONFIG_KEYS.AUTH_SIGNUPS_OPEN.target,
      },
    });
    await app.close();
  });

  it('reports waitlist mode on the public auth config', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/auth/config').expect(200);
    expect(res.body.signupMode).toBe('waitlist');
  });

  it('refuses a stranger and creates nothing', async () => {
    const res = await signup(STRANGER).expect(403);
    expect(res.body.code).toBe('SIGNUPS_CLOSED');
    expect(res.body.message).toMatch(/waitlist/i);
    expect(await prisma.user.count({ where: { email: STRANGER } })).toBe(0);
  });

  it.each([
    ['pending', PENDING],
    ['declined', DECLINED],
  ] as const)('refuses a %s waitlist entry', async (status, email) => {
    await waitlist(email, status);
    const res = await signup(email).expect(403);
    expect(res.body.code).toBe('SIGNUPS_CLOSED');
    expect(await prisma.user.count({ where: { email } })).toBe(0);
  });

  it('mails an invited email a link, and only that link creates the account', async () => {
    await waitlist(INVITED, 'invited');
    const status = async () =>
      (await prisma.advertiserWaitlist.findUnique({ where: { email: INVITED } }))?.status;

    // Knowing an invited address is not enough: no account, invite unused.
    const token = await mailedInviteToken('  Signup-Waitlist-Invited@Ateva.TEST ');
    expect(await prisma.user.count({ where: { email: INVITED } })).toBe(0);
    expect(await status()).toBe('invited');

    // The inbox owner comes back with the link (any casing still matches).
    const res = await signup('signup-waitlist-INVITED@ateva.test', token).expect(201);
    expect(res.body.user.email).toBe(INVITED);
    const user = await prisma.user.findUnique({ where: { email: INVITED } });
    expect(user?.emailVerified).toBe(true);
    expect(await status()).toBe('onboarded');
  });

  it('refuses a link minted for a different invited email', async () => {
    await waitlist(OTHER_INVITED, 'invited');
    await waitlist(RACE, 'invited');
    const otherToken = await mailedInviteToken(OTHER_INVITED);
    const res = await signup(RACE, otherToken).expect(400);
    expect(res.body.code).toBe('INVITE_TOKEN_INVALID');
    expect(await prisma.user.count({ where: { email: RACE } })).toBe(0);
  });

  it('answers a closed gate the same for an existing account (no 409 oracle)', async () => {
    await setOpen(true);
    await signup(EXISTING).expect(201);
    await setOpen(false);

    const res = await signup(EXISTING).expect(403);
    expect(res.body.code).toBe('SIGNUPS_CLOSED');
  });

  it('still lets an existing account sign in while signups are closed', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: EXISTING, password: PASSWORD })
      .expect(200);
    expect(res.body.user.email).toBe(EXISTING);
  });

  it('reopens signups at runtime without a restart', async () => {
    await setOpen(true);
    const config = await request(app.getHttpServer()).get('/api/v1/auth/config').expect(200);
    expect(config.body.signupMode).toBe('open');
    await signup(STRANGER).expect(201);
  });

  it('creates exactly one account when one invite link is used twice at once', async () => {
    await waitlist(RACE, 'invited');
    const token = await mailedInviteToken(RACE);
    const results = await Promise.all([signup(RACE, token), signup(RACE, token)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await prisma.user.count({ where: { email: RACE } })).toBe(1);
  });
});
