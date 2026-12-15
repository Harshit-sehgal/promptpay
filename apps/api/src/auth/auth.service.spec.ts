import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { Prisma } from '@ateva/db';
import { generateTotp } from '@ateva/shared';

import { TEST_JWT_PRIVATE_KEY, TEST_JWT_PUBLIC_KEY } from './__fixtures__/test-keys';
import { TEST_JWT_PRIVATE_KEY_2, TEST_JWT_PUBLIC_KEY_2 } from './__fixtures__/test-keys-2';
import { AuthService } from './auth.service';
import { GoogleOAuthDto } from './dto/google-oauth.dto';
import { deriveKeyId } from './jwt-key-id';

// ── Prisma mock ──
const mockPrisma = {
  $transaction: vi.fn((cb) => cb(mockPrisma)),
  $queryRaw: vi.fn().mockResolvedValue([]),
  $executeRaw: vi.fn().mockResolvedValue([]),
  user: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  },
  userSettings: { create: vi.fn() },
  trustScore: { create: vi.fn() },
  advertiser: { create: vi.fn() },
  referral: { create: vi.fn() },
  consent: { create: vi.fn().mockResolvedValue({}) },
  session: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  apiKey: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
  auditLog: { create: vi.fn().mockResolvedValue({}) },
};
// Email canonicalization: auth resolves user.findUnique then user.findFirst.
// Mirror findFirst onto findUnique so every `findUnique` stub also drives `findFirst`.
mockPrisma.user.findFirst.mockImplementation(
  () => mockPrisma.user.findUnique.getMockImplementation()?.() ?? Promise.resolve(undefined),
);
const prismaRef = mockPrisma as any;

function makeService(overrides?: Record<string, string>) {
  const secret = overrides?.JWT_SECRET ?? 'test-secret-at-least-32-characters-long';
  const jwt = new JwtService({
    privateKey: TEST_JWT_PRIVATE_KEY,
    publicKey: TEST_JWT_PUBLIC_KEY,
    signOptions: {
      algorithm: 'RS256',
      keyid: deriveKeyId(TEST_JWT_PUBLIC_KEY),
      expiresIn: '15m',
    },
    verifyOptions: { algorithms: ['RS256'] },
  });
  const config = {
    get: vi.fn((key: string, fallback?: string) => {
      if (key === 'JWT_SECRET') return secret;
      if (key === 'JWT_PRIVATE_KEY') return TEST_JWT_PRIVATE_KEY;
      if (key === 'JWT_PUBLIC_KEY') return TEST_JWT_PUBLIC_KEY;
      if (key === 'JWT_PUBLIC_KEYS') return overrides?.JWT_PUBLIC_KEYS;
      if (key === 'JWT_ACCESS_TTL') return '15m';
      if (key === 'JWT_REFRESH_TTL') return '30d';
      if (key === 'NODE_ENV') return 'test';
      return fallback ?? null;
    }),
  } as unknown as ConfigService;

  const googleVerifier = {
    verify: vi.fn(),
    verifyRecent: vi.fn(),
  } as any;
  const fraud = {
    computeTrustScore: vi.fn().mockResolvedValue(40),
  } as any;
  const email = {
    sendEmailVerification: vi.fn().mockResolvedValue({ delivered: true, driver: 'console' }),
    sendSignupInvite: vi.fn().mockResolvedValue({ delivered: true, driver: 'console' }),
    sendPasswordReset: vi.fn().mockResolvedValue({ delivered: true, driver: 'console' }),
    sendPasswordChanged: vi.fn().mockResolvedValue({ delivered: true, driver: 'console' }),
  } as any;
  const audit = {
    log: vi.fn().mockResolvedValue(undefined),
    logStrict: vi.fn().mockResolvedValue(undefined),
  } as any;
  // Open by default so the existing account-creation specs exercise creation;
  // the waitlist specs below close it explicitly.
  const signupGate = {
    assertCanCreateAccount: vi.fn().mockResolvedValue('open'),
    markOnboarded: vi.fn().mockResolvedValue(undefined),
    getMode: vi.fn().mockResolvedValue('open'),
  } as any;

  return {
    service: new AuthService(
      prismaRef,
      jwt,
      config,
      googleVerifier,
      fraud,
      email,
      audit,
      signupGate,
    ),
    signupGate,
    jwt,
    config,
    googleVerifier,
    fraud,
    email,
    audit,
    createAccessToken: (sub: string, role: string, ttl = '15m', jti = 'access-jti') =>
      jwt.signAsync({ sub, role, aud: ['ateva-client', 'access'], jti }, {
        expiresIn: ttl,
        issuer: 'ateva',
      } as any),
    createRefreshToken: (sub: string, role: string, family: string, ttl = '30d', jti = 'sess-1') =>
      jwt.signAsync({ sub, role, family, aud: ['ateva-client', 'refresh'], jti }, {
        expiresIn: ttl,
        issuer: 'ateva',
      } as any),
  };
}

describe('AuthService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('constructor — JWT key validation', () => {
    it('rejects JWT_SECRET shorter than 32 characters', () => {
      expect(() => makeService({ JWT_SECRET: 'too-short' })).toThrow(
        'JWT_SECRET must be defined and at least 32 characters',
      );
    });

    it('rejects missing RS256 keys', () => {
      const config = {
        get: vi.fn((key: string, fallback?: string) => {
          if (key === 'JWT_SECRET') return 'test-secret-at-least-32-characters-long';
          if (key === 'JWT_ACCESS_TTL') return '15m';
          if (key === 'JWT_REFRESH_TTL') return '30d';
          if (key === 'NODE_ENV') return 'test';
          return fallback ?? null;
        }),
      } as unknown as ConfigService;
      const jwt = new JwtService({});
      expect(
        () =>
          new AuthService(
            prismaRef,
            jwt,
            config,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
          ),
      ).toThrow('JWT_PRIVATE_KEY and JWT_PUBLIC_KEY must be defined for RS256 token signing');
    });

    it('accepts RS256 keys and JWT_SECRET of 32+ characters', () => {
      expect(() => makeService()).not.toThrow();
    });
  });

  describe('getMe', () => {
    it('returns auth-provider flags without leaking password hashes', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-1',
        email: 'adv@example.com',
        name: 'Advertiser',
        role: 'advertiser',
        status: 'active',
        trustLevel: 'normal',
        country: 'US',
        emailVerified: true,
        passwordHash: '$2a$12$hash',
        googleVerified: false,
        githubVerified: false,
        referralCode: null,
        createdAt: new Date('2026-07-09T00:00:00.000Z'),
      });

      const result = await service.getMe('u-1');

      expect(result).toMatchObject({
        id: 'u-1',
        email: 'adv@example.com',
        hasPassword: true,
        googleVerified: false,
      });
      expect('passwordHash' in result).toBe(false);
    });
  });

  describe('sanitizeUser', () => {
    it('never returns secret or 2FA backup-code material', () => {
      const { service } = makeService();
      const safe = service.sanitizeUser({
        id: 'u-1',
        email: 'a@b.com',
        passwordHash: 'h',
        twoFactorSecret: 's',
        twoFactorBackupCodeHashes: ['x', 'y'],
        twoFactorLastTotpStep: 123,
        googleId: 'g',
        githubId: 'gh',
      });
      expect(Object.keys(safe).sort()).toEqual(['email', 'id']);
    });
  });

  describe('signUp', () => {
    it('retries a referral-code collision in a fresh transaction', async () => {
      // Postgres aborts a transaction after a failed statement, so a retry
      // inside the same transaction can never succeed. Model that here.
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      let txNo = 0;
      const failedTx = new Set<number>();
      mockPrisma.$transaction.mockImplementation(async (cb: any) => {
        const mine = ++txNo;
        const tx = {
          ...mockPrisma,
          user: {
            ...mockPrisma.user,
            create: async (args: any) => {
              if (failedTx.has(mine)) throw new Error('current transaction is aborted');
              return mockPrisma.user.create(args).catch((err: unknown) => {
                failedTx.add(mine);
                throw err;
              });
            },
          },
        };
        return cb(tx);
      });
      const collision = Object.assign(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
          meta: { target: ['referralCode'] },
        }),
      );
      mockPrisma.user.create.mockRejectedValueOnce(collision).mockResolvedValueOnce({
        id: 'u-r',
        email: 'dev@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: '$2a$12$hash',
      });
      try {
        const result = await service.signUp({
          email: 'dev@test.com',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
        });
        expect(result.user.id).toBe('u-r');
        expect(mockPrisma.user.create).toHaveBeenCalledTimes(2);
      } finally {
        mockPrisma.$transaction.mockImplementation((cb: any) => cb(mockPrisma));
      }
    });

    it('creates a new user and returns token pair', async () => {
      const { service, audit } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u-1',
        email: 'dev@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: '$2a$12$hash',
      });
      // referral code update after creation
      mockPrisma.user.update.mockResolvedValue({
        id: 'u-1',
        email: 'dev@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: '$2a$12$hash',
        referralCode: 'ABCD1234',
      });

      const result = await service.signUp({
        email: 'dev@test.com',
        password: 'password123',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
      });
      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.user.email).toBe('dev@test.com');
      expect(mockPrisma.userSettings.create).toHaveBeenCalled();
      expect(mockPrisma.trustScore.create).toHaveBeenCalled();
      expect(mockPrisma.session.create).toHaveBeenCalled();
      expect(audit.logStrict).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'signup', targetId: 'u-1' }),
        expect.anything(),
      );
    });

    it('throws ConflictException for duplicate email', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'exists', email: 'a@b.com' });
      await expect(
        service.signUp({
          email: 'a@b.com',
          password: 'pw',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects signup without age/terms consent (A-034)', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.signUp({ email: 'x@x.com', password: 'password123', role: 'developer' as any }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.signUp({
          email: 'x@x.com',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: false,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(mockPrisma.consent.create).not.toHaveBeenCalled();
    });

    it('persists terms + privacy consent on accepted signup (A-034)', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u-consent',
        email: 'consent@test.com',
        role: 'developer',
        status: 'active',
      });

      await service.signUp({
        email: 'consent@test.com',
        password: 'password123',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
        policyVersion: '2026-07-01',
      });

      expect(mockPrisma.consent.create).toHaveBeenCalledTimes(2);
      const purposes = mockPrisma.consent.create.mock.calls.map((c: any) => c[0].data.purpose);
      expect(purposes).toContain('terms_of_service');
      expect(purposes).toContain('privacy_policy');
      const versions = mockPrisma.consent.create.mock.calls.map((c: any) => c[0].data.version);
      expect(versions).toEqual(['2026-07-01', '2026-07-01']);
    });

    it('rejects stale client policy versions before creating a user (A-034)', async () => {
      const { service } = makeService();

      await expect(
        service.signUp({
          email: 'stale@test.com',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
          policyVersion: '2025-01-01',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(mockPrisma.consent.create).not.toHaveBeenCalled();
    });

    it('rejects signup when the accepted policyVersion does not match the server-required versions (A-047 fail-closed)', async () => {
      const { service } = makeService();

      await expect(
        service.signUp({
          email: 'mismatch@test.com',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
          // Off-by-one-day version the client accepted but the server rejects.
          policyVersion: '2026-07-02',
        }),
      ).rejects.toThrow(BadRequestException);

      // Fail-closed: no account or consent rows may be created when the
      // version the client asserted is not the current required version.
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(mockPrisma.consent.create).not.toHaveBeenCalled();
    });

    it('fails signup before issuing tokens when consent persistence fails (A-034)', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u-consent-fail',
        email: 'consent-fail@test.com',
        role: 'developer',
        status: 'active',
      });
      mockPrisma.consent.create.mockRejectedValueOnce(new Error('consent write failed'));

      await expect(
        service.signUp({
          email: 'consent-fail@test.com',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
        }),
      ).rejects.toThrow('consent write failed');

      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('rolls back user creation if subsequent onboarding step fails', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u-1',
        email: 'dev@test.com',
        role: 'developer',
        status: 'active',
      });
      mockPrisma.userSettings.create.mockRejectedValueOnce(new Error('DB write failed'));

      await expect(
        service.signUp({
          email: 'dev@test.com',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
        }),
      ).rejects.toThrow('DB write failed');
    });
  });

  describe('login', () => {
    it('throws UnauthorizedException if user not found', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      await expect(service.login({ email: 'x@x.com', password: 'pw' })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('returns tokens on valid credentials', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-2',
        email: 'ok@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
        twoFactorEnabled: false,
        twoFactorSecret: 'JBSWY3DPEHPK3PXP',
      });
      const result = await service.login({ email: 'ok@test.com', password: 'mypassword' });
      expect(result.accessToken).toBeDefined();
      expect('twoFactorSecret' in result.user).toBe(false);
      expect(mockPrisma.session.create).toHaveBeenCalled();
    });

    it('requires a valid TOTP code when two-factor authentication is enabled', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-2fa',
        email: '2fa@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
        twoFactorEnabled: true,
        twoFactorSecret: 'JBSWY3DPEHPK3PXP',
      });

      await expect(
        service.login({ email: '2fa@test.com', password: 'mypassword' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('returns tokens for an MFA-enabled user with a valid TOTP code', async () => {
      const { service } = makeService();
      const secret = 'JBSWY3DPEHPK3PXP';
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-2fa',
        email: '2fa@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
        twoFactorEnabled: true,
        twoFactorSecret: secret,
      });

      const result = await service.login({
        email: '2fa@test.com',
        password: 'mypassword',
        twoFactorToken: generateTotp(secret),
      });
      expect(result.accessToken).toBeDefined();
      expect(mockPrisma.session.create).toHaveBeenCalled();
    });

    it('refuses a TOTP code whose time step was already used', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-08T12:00:10Z'));
      onTestFinished(() => vi.useRealTimers());
      const { service } = makeService();
      const secret = 'JBSWY3DPEHPK3PXP';
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-2fa',
        email: '2fa@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
        twoFactorEnabled: true,
        twoFactorSecret: secret,
      });
      // The compare-and-set finds the step already consumed.
      mockPrisma.user.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.login({
          email: '2fa@test.com',
          password: 'mypassword',
          twoFactorToken: generateTotp(secret),
        }),
      ).rejects.toThrow('already used');
      const step = Math.floor(Date.now() / 30_000);
      expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'u-2fa',
          OR: [{ twoFactorLastTotpStep: null }, { twoFactorLastTotpStep: { lt: step } }],
        },
        data: { twoFactorLastTotpStep: step },
      });
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException on wrong password', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-2',
        email: 'bad@pw.com',
        role: 'developer',
        status: 'active',
        passwordHash: await (await import('bcryptjs')).hash('realpw', 12),
      });
      await expect(service.login({ email: 'bad@pw.com', password: 'wrongpw' })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('does not issue tokens for restricted accounts', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-restricted',
        email: 'restricted@test.com',
        role: 'developer',
        status: 'restricted',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
      });

      await expect(
        service.login({ email: 'restricted@test.com', password: 'mypassword' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('does not issue tokens for banned accounts', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-banned',
        email: 'banned@test.com',
        role: 'developer',
        status: 'banned',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
      });

      await expect(
        service.login({ email: 'banned@test.com', password: 'mypassword' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('does not issue tokens for deleted accounts', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-deleted',
        email: 'deleted@test.com',
        role: 'developer',
        status: 'deleted',
        passwordHash: await (await import('bcryptjs')).hash('mypassword', 12),
      });

      await expect(
        service.login({ email: 'deleted@test.com', password: 'mypassword' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });
  });

  describe('refresh — token rotation', () => {
    it('returns a new token pair with same family', async () => {
      const { service, createRefreshToken } = makeService();
      const family = 'fam-abc';
      const oldRefresh = await createRefreshToken('u-3', 'developer', family, '30d', 'sess-1');

      // First updateMany (CAS) succeeds
      mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.session.findUnique.mockResolvedValue({
        id: 'sess-1',
        userId: 'u-3',
        tokenFamily: family,
        tokenHash: await (await import('bcryptjs')).hash(oldRefresh, 4),
        revoked: false,
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-3',
        status: 'active',
        role: 'developer',
        email: 'ok@test.com',
      });

      const result = await service.refresh(oldRefresh);
      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'sess-1' }),
          data: { revoked: true },
        }),
      );
      expect(mockPrisma.session.create).toHaveBeenCalled();
    });

    it('revokes all sessions on token reuse (replay detection)', async () => {
      const { service, createRefreshToken } = makeService();
      const family = 'fam-replay';
      const oldRefresh = await createRefreshToken('u-4', 'developer', family, '30d', 'sess-2');

      // CAS fails (session already revoked) → load raced session to get family
      mockPrisma.session.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.session.findUnique.mockResolvedValue({
        id: 'sess-2',
        userId: 'u-4',
        tokenFamily: family,
        tokenHash: await (await import('bcryptjs')).hash(oldRefresh, 4),
        revoked: true,
      });

      await expect(service.refresh(oldRefresh)).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'u-4' }),
          data: { revoked: true },
        }),
      );
    });

    it('revoked session cannot refresh — all sessions revoked', async () => {
      const { service, createRefreshToken } = makeService();
      const family = 'fam-revoked';
      const oldRefresh = await createRefreshToken('u-4b', 'developer', family, '30d', 'sess-rev');

      // CAS fails (session already revoked) → load raced session to get family
      mockPrisma.session.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.session.findUnique.mockResolvedValue({
        id: 'sess-rev',
        userId: 'u-4b',
        tokenFamily: family,
        tokenHash: await (await import('bcryptjs')).hash(oldRefresh, 4),
        revoked: true,
      });

      await expect(service.refresh(oldRefresh)).rejects.toThrow(
        'Token reuse detected. Every session in this sign-in was revoked.',
      );
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'u-4b' }),
          data: { revoked: true },
        }),
      );
    });

    it('revokes all sessions if no session found for token', async () => {
      const { service, createRefreshToken } = makeService();
      const oldRefresh = await createRefreshToken(
        'u-5',
        'developer',
        'fam-ghost',
        '30d',
        'sess-ghost',
      );

      mockPrisma.session.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.session.findUnique.mockResolvedValue(null);

      await expect(service.refresh(oldRefresh)).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ userId: 'u-5' }) }),
      );
    });

    it('throws on malformed jwt', async () => {
      const { service } = makeService();
      await expect(service.refresh('not-a-valid-jwt')).rejects.toThrow(UnauthorizedException);
    });

    it('does not rotate refresh tokens for restricted accounts', async () => {
      const { service, createRefreshToken } = makeService();
      const family = 'fam-restricted';
      const oldRefresh = await createRefreshToken(
        'u-restricted',
        'developer',
        family,
        '30d',
        'sess-restricted',
      );

      mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.session.findUnique.mockResolvedValue({
        id: 'sess-restricted',
        userId: 'u-restricted',
        tokenFamily: family,
        tokenHash: await (await import('bcryptjs')).hash(oldRefresh, 4),
        revoked: true,
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-restricted',
        status: 'restricted',
        role: 'developer',
        email: 'restricted@test.com',
      });

      await expect(service.refresh(oldRefresh)).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });
  });

  describe('access token — jti (session tracking)', () => {
    it('includes jti in the access token payload', async () => {
      const { service, jwt } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-jti',
        email: 'jti@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: await (await import('bcryptjs')).hash('pw', 12),
      });

      const result = await service.login({ email: 'jti@test.com', password: 'pw' });
      const decoded = await jwt.verifyAsync(result.accessToken);
      expect(decoded.jti).toBeDefined();
      expect(typeof decoded.jti).toBe('string');
    });
  });

  describe('logout', () => {
    it('revokes all sessions for the user', async () => {
      const { service } = makeService();
      mockPrisma.session.updateMany.mockResolvedValue({});
      await service.logout('u-6');
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u-6' } }),
      );
    });
  });

  describe('email verification flow', () => {
    it('should generate verification token and send email if not already verified', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-verify',
        email: 'test@verify.com',
        emailVerified: false,
      });

      const res = await service.requestEmailVerification('u-verify');
      expect(res.token).toBeDefined();
      expect(res.message).toBe('Verification email sent');
      expect(email.sendEmailVerification).toHaveBeenCalledWith('test@verify.com', res.token);
    });

    it('should throw BadRequestException on request if already verified', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-verify',
        email: 'test@verify.com',
        emailVerified: true,
      });

      await expect(service.requestEmailVerification('u-verify')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should confirm verification, update flag, and recalculate trust score', async () => {
      const { service, fraud } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-verify',
        email: 'test@verify.com',
        emailVerified: false,
      });
      mockPrisma.user.update.mockResolvedValue({ id: 'u-verify', emailVerified: true });

      const reqRes = await service.requestEmailVerification('u-verify');
      const confirmRes = await service.confirmEmailVerification(reqRes.token);

      expect(confirmRes.message).toBe('Email verified successfully');
      expect(confirmRes.email).toBe('test@verify.com');
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u-verify' },
        data: { emailVerified: true },
      });
      expect(fraud.computeTrustScore).toHaveBeenCalledWith('u-verify');
    });

    it('should throw BadRequestException if token is expired (A-015)', async () => {
      const { service, jwt } = makeService();
      // Sign with RS256 (matching the module config) so the token is a valid
      // RS256 token that has already expired — exercising the expiry check.
      const expired = await jwt.signAsync(
        { sub: 'u-verify', email: 'test@verify.com', action: 'email-verification' },
        {
          algorithm: 'RS256',
          expiresIn: '-1h',
        },
      );
      await expect(service.confirmEmailVerification(expired)).rejects.toThrow(BadRequestException);
    });

    it('should not send a new verification email or create state when re-requesting for an already-verified user (A-015)', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-verify',
        email: 'test@verify.com',
        emailVerified: true,
      });

      await expect(service.requestEmailVerification('u-verify')).rejects.toThrow(
        BadRequestException,
      );
      expect(email.sendEmailVerification).not.toHaveBeenCalled();
    });
  });

  describe('password reset flow', () => {
    const resetUser = {
      id: 'u-reset',
      email: 'reset@test.com',
      role: 'developer',
      status: 'active',
      passwordHash: '$2a$12$original-hash',
    };

    it('returns a generic message and does not send email for unknown accounts', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);

      const res = await service.requestPasswordReset('nobody@test.com');
      expect(res.message).toContain('If an account exists');
      expect((res as any).token).toBeUndefined();
      expect(email.sendPasswordReset).not.toHaveBeenCalled();
    });

    it('returns a generic message and does not send email for banned accounts', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({ ...resetUser, status: 'banned' });

      const res = await service.requestPasswordReset('reset@test.com');
      expect(res.message).toContain('If an account exists');
      expect(email.sendPasswordReset).not.toHaveBeenCalled();
    });

    it('returns a generic message and does not send email for restricted accounts', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({ ...resetUser, status: 'restricted' });

      const res = await service.requestPasswordReset('reset@test.com');
      expect(res.message).toContain('If an account exists');
      expect(email.sendPasswordReset).not.toHaveBeenCalled();
    });

    it('issues a token and sends the reset email for a valid account', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);

      const res = await service.requestPasswordReset('reset@test.com');
      expect((res as any).token).toBeDefined();
      expect(email.sendPasswordReset).toHaveBeenCalledWith('reset@test.com', (res as any).token);
    });

    it('resets the password, revokes all sessions, and sends a notification', async () => {
      const { service, email } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);

      const reqRes = await service.requestPasswordReset('reset@test.com');
      const res = await service.resetPassword((reqRes as any).token, 'new-password-123');

      expect(res.message).toContain('Password reset successfully');
      expect(mockPrisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u-reset' },
          data: { passwordHash: expect.stringMatching(/^\$2[aby]\$/) },
        }),
      );
      expect(mockPrisma.session.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u-reset' } }),
      );
      expect(email.sendPasswordChanged).toHaveBeenCalledWith('reset@test.com');
    });

    it('rejects a reset token after the password has changed (single-use)', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);

      const reqRes = await service.requestPasswordReset('reset@test.com');

      // Password changed since the token was issued → fingerprint mismatch
      mockPrisma.user.findUnique.mockResolvedValue({
        ...resetUser,
        passwordHash: '$2a$12$different-hash',
      });

      await expect(
        service.resetPassword((reqRes as any).token, 'new-password-123'),
      ).rejects.toThrow('Reset token is no longer valid');
    });

    it('rejects invalid tokens and tokens with the wrong action', async () => {
      const { service, jwt } = makeService();

      await expect(service.resetPassword('garbage-token', 'new-password-123')).rejects.toThrow(
        BadRequestException,
      );

      // Sign with RS256 (matching the module config) so the token passes
      // verification but has the wrong action — exercising the action check.
      const wrongAction = await jwt.signAsync(
        {
          sub: 'u-reset',
          action: 'email-verification',
          fp: 'abc',
          iss: 'ateva',
          aud: 'password-reset',
        },
        {
          algorithm: 'RS256',
          expiresIn: '1h',
        },
      );
      await expect(service.resetPassword(wrongAction, 'new-password-123')).rejects.toThrow(
        'Invalid token action',
      );
    });

    it('rejects reset for banned accounts', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);
      const reqRes = await service.requestPasswordReset('reset@test.com');

      mockPrisma.user.findUnique.mockResolvedValue({ ...resetUser, status: 'banned' });
      // Security: a banned/deleted account must NOT be distinguishable from an
      // invalid/expired token — that would let an attacker enumerate account
      // status via the reset flow. Both branches return the identical
      // BadRequestException "Invalid or expired reset token".
      await expect(
        service.resetPassword((reqRes as any).token, 'new-password-123'),
      ).rejects.toThrow('Invalid or expired reset token');
    });

    it('rejects reset for restricted accounts', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);
      const reqRes = await service.requestPasswordReset('reset@test.com');

      mockPrisma.user.findUnique.mockResolvedValue({ ...resetUser, status: 'restricted' });
      await expect(
        service.resetPassword((reqRes as any).token, 'new-password-123'),
      ).rejects.toThrow('Invalid or expired reset token');
    });
  });

  describe('waitlist-only signups', () => {
    const closed = () =>
      new ForbiddenException({
        statusCode: 403,
        code: 'SIGNUPS_CLOSED',
        message: 'Ateva is invite-only right now. Join the waitlist.',
      });
    const created = {
      id: 'u-w',
      email: 'friend@test.com',
      role: 'developer',
      status: 'active',
      passwordHash: '$2a$12$hash',
    };

    it('refuses email signup before any lookup, hash, or write when the gate is closed', async () => {
      const { service, signupGate } = makeService();
      signupGate.assertCanCreateAccount.mockRejectedValueOnce(closed());

      await expect(
        service.signUp({
          email: '  Stranger@Test.com ',
          password: 'password123',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(signupGate.assertCanCreateAccount).toHaveBeenCalledWith('stranger@test.com');
      // Same answer for known and unknown emails: no existence lookup ran.
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(signupGate.markOnboarded).not.toHaveBeenCalled();
    });

    it('refuses before the consent check, so the waitlist message wins', async () => {
      const { service, signupGate } = makeService();
      signupGate.assertCanCreateAccount.mockRejectedValueOnce(closed());
      await expect(
        service.signUp({ email: 'x@test.com', password: 'password123', role: 'developer' as any }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    const signUpFriend = (service: AuthService, extra: Record<string, unknown> = {}) =>
      service.signUp({
        email: 'Friend@Test.com',
        password: 'password123',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
        ...extra,
      } as any);

    const invitedService = () => {
      const made = makeService();
      made.signupGate.assertCanCreateAccount.mockResolvedValue('invited');
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue(created);
      mockPrisma.user.update.mockResolvedValue({ ...created, referralCode: 'ABCD1234' });
      return made;
    };

    /** The link the API mails, as the inbox owner would receive it. */
    const mailedToken = async (service: AuthService, email: any) => {
      const res: any = await signUpFriend(service);
      expect(email.sendSignupInvite).toHaveBeenCalledWith(
        'friend@test.com',
        expect.any(String),
        expect.anything(),
      );
      return { res, token: email.sendSignupInvite.mock.calls[0][1] as string };
    };

    it('mails an invited inbox a link instead of creating the account', async () => {
      // Knowing an invited address must not be enough to claim the invite.
      const { service, signupGate, email } = invitedService();
      const { res, token } = await mailedToken(service, email);
      expect(res).toMatchObject({ inviteEmailSent: true, code: 'INVITE_EMAIL_SENT' });
      expect(res).not.toHaveProperty('user');
      expect(res).not.toHaveProperty('accessToken');
      expect(res.inviteToken).toBe(token); // NODE_ENV=test exposes it, like verification
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(signupGate.markOnboarded).not.toHaveBeenCalled();
    });

    it('mails the chosen account type and referral code with the invite', async () => {
      const { service, email } = invitedService();
      await signUpFriend(service, { role: 'advertiser', referrerCode: 'FRIEND01' });
      expect(email.sendSignupInvite).toHaveBeenCalledWith('friend@test.com', expect.any(String), {
        role: 'advertiser',
        referrerCode: 'FRIEND01',
      });
    });

    it('hides the token outside dev/test', async () => {
      const { service, email, config } = invitedService();
      const realGet = config.get.getMockImplementation?.() ?? config.get;
      vi.spyOn(config, 'get').mockImplementation((key: string, fallback?: unknown) =>
        key === 'NODE_ENV' ? 'production' : realGet.call(config, key, fallback),
      );
      const { res } = await mailedToken(service, email);
      expect(res).not.toHaveProperty('inviteToken');
    });

    it('creates nothing and says so when the invite mail cannot be sent', async () => {
      const { service, email } = invitedService();
      email.sendSignupInvite.mockResolvedValueOnce({ delivered: false, permanent: false });
      await expect(signUpFriend(service)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('creates a verified account and uses the invite once the mailed link comes back', async () => {
      const { service, signupGate, email } = invitedService();
      const { token } = await mailedToken(service, email);

      const res: any = await signUpFriend(service, { inviteToken: token });
      expect(res.user).toBeDefined();
      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email: 'friend@test.com', emailVerified: true }),
        }),
      );
      expect(signupGate.markOnboarded).toHaveBeenCalledWith('friend@test.com');
    });

    it('refuses a link minted for another invited email', async () => {
      const { service, email } = invitedService();
      await service.signUp({
        email: 'other@test.com',
        password: 'password123',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
      });
      const otherToken = email.sendSignupInvite.mock.calls[0][1];

      const err: any = await signUpFriend(service, { inviteToken: otherToken }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'INVITE_TOKEN_INVALID' });
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it.each([
      ['garbage', 'not-a-jwt'],
      ['another audience', 'ACCESS'],
    ])('refuses a %s invite token', async (_label, kind) => {
      const { service, jwt } = invitedService();
      const token =
        kind === 'ACCESS'
          ? await jwt.signAsync(
              { email: 'friend@test.com', action: 'signup-invite', aud: 'access' },
              { algorithm: 'RS256', expiresIn: '1h' },
            )
          : kind;
      await expect(signUpFriend(service, { inviteToken: token })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('ignores a stale invite token once signups are open', async () => {
      const { service, signupGate } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue(created);
      mockPrisma.user.update.mockResolvedValue({ ...created, referralCode: 'ABCD1234' });
      const res: any = await signUpFriend(service, { inviteToken: 'expired-or-junk' });
      expect(res.user).toBeDefined();
      expect(mockPrisma.user.create.mock.calls[0][0].data).not.toHaveProperty('emailVerified');
      expect(signupGate.markOnboarded).not.toHaveBeenCalled();
    });

    it('answers 409 for an invited email that already has an account, mailing nothing', async () => {
      const { service, email } = invitedService();
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'u-existing', email: 'friend@test.com' });
      await expect(signUpFriend(service)).rejects.toBeInstanceOf(ConflictException);
      expect(email.sendSignupInvite).not.toHaveBeenCalled();
    });

    it('marks the invite onboarded once the inbox confirms', async () => {
      const { service, signupGate } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-verify',
        email: 'friend@test.com',
        emailVerified: false,
      });
      mockPrisma.user.update.mockResolvedValue({ id: 'u-verify', emailVerified: true });
      const { token } = await service.requestEmailVerification('u-verify');

      await service.confirmEmailVerification(token);
      expect(signupGate.markOnboarded).toHaveBeenCalledWith('friend@test.com');
    });

    it('lets an existing Google user sign in without consulting the gate', async () => {
      const { service, googleVerifier, signupGate } = makeService();
      signupGate.assertCanCreateAccount.mockRejectedValue(closed());
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-existing',
        email: 'old@test.com',
        email_verified: true,
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-old',
        email: 'old@test.com',
        googleId: 'google-existing',
        role: 'developer',
        status: 'active',
      });

      const res = await service.googleOAuth({ idToken: 'tok' });
      expect(res.user.id).toBe('u-old');
      expect(signupGate.assertCanCreateAccount).not.toHaveBeenCalled();
    });

    it('refuses a brand-new Google account when the gate is closed', async () => {
      const { service, googleVerifier, signupGate } = makeService();
      signupGate.assertCanCreateAccount.mockRejectedValueOnce(closed());
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-new',
        email: 'New@Test.com',
        email_verified: true,
      });
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.googleOAuth({
          idToken: 'tok',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(signupGate.assertCanCreateAccount).toHaveBeenCalledWith('new@test.com');
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('marks an invited email onboarded after a new Google signup', async () => {
      const { service, googleVerifier, signupGate } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-invited',
        email: 'friend@test.com',
        email_verified: true,
      });
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({ ...created, googleId: 'google-invited' });
      mockPrisma.user.update.mockResolvedValue({ ...created, googleId: 'google-invited' });

      await service.googleOAuth({
        idToken: 'tok',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
      });
      expect(signupGate.markOnboarded).toHaveBeenCalledWith('friend@test.com');
    });
  });

  describe('googleOAuth flow', () => {
    it('should log in existing user by googleId', async () => {
      const { service, googleVerifier } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-123',
        email: 'google@test.com',
        email_verified: true,
        name: 'Google User',
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-google',
        email: 'google@test.com',
        googleId: 'google-123',
        role: 'developer',
        status: 'active',
      });

      const res = await service.googleOAuth({ idToken: 'some-token' });
      expect(res.user.id).toBe('u-google');
      expect(res.accessToken).toBeDefined();
    });

    it('requires a valid TOTP code for an MFA-enabled Google account', async () => {
      const { service, googleVerifier } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-2fa',
        email: 'google-2fa@test.com',
        email_verified: true,
        name: 'Google MFA User',
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-google-2fa',
        email: 'google-2fa@test.com',
        googleId: 'google-2fa',
        role: 'developer',
        status: 'active',
        twoFactorEnabled: true,
        twoFactorSecret: 'JBSWY3DPEHPK3PXP',
      });

      await expect(service.googleOAuth({ idToken: 'some-token' })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('does not issue tokens for restricted Google accounts', async () => {
      const { service, googleVerifier } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-restricted',
        email: 'google-restricted@test.com',
        email_verified: true,
        name: 'Restricted Google User',
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-google-restricted',
        email: 'google-restricted@test.com',
        googleId: 'google-restricted',
        role: 'developer',
        status: 'restricted',
      });

      await expect(service.googleOAuth({ idToken: 'some-token' })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('should create a new developer profile and return tokens if new user signs up via Google', async () => {
      const { service, googleVerifier, audit } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-456',
        email: 'new-google@test.com',
        email_verified: true,
        name: 'New Google User',
      });
      // Mock findUnique to return null (user doesn't exist)
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'u-new-google',
        email: 'new-google@test.com',
        googleId: 'google-456',
        role: 'developer',
        status: 'active',
      });
      mockPrisma.user.update.mockResolvedValue({
        id: 'u-new-google',
        email: 'new-google@test.com',
        googleId: 'google-456',
        role: 'developer',
        status: 'active',
      });

      const res = await service.googleOAuth({
        idToken: 'some-token',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
      });
      expect(res.user.id).toBe('u-new-google');
      expect(res.accessToken).toBeDefined();
      const purposes = mockPrisma.consent.create.mock.calls.map((c: any) => c[0].data.purpose);
      expect(purposes).toContain('terms_of_service');
      expect(purposes).toContain('privacy_policy');
      expect(audit.logStrict).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'google_signup', targetId: 'u-new-google' }),
        expect.anything(),
      );
    });

    it('rejects first-time Google signup without age/terms consent (A-034)', async () => {
      const { service, googleVerifier } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-789',
        email: 'noconsent@test.com',
        email_verified: true,
        name: 'No Consent',
      });
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.googleOAuth({ idToken: 'some-token', role: 'developer' as any }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('rejects first-time Google signup with a stale policy version (A-034)', async () => {
      const { service, googleVerifier } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-stale',
        email: 'google-stale@test.com',
        email_verified: true,
        name: 'Stale Policy',
      });
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.googleOAuth({
          idToken: 'some-token',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
          policyVersion: '2025-01-01',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
      expect(mockPrisma.consent.create).not.toHaveBeenCalled();
    });
  });

  describe('two-factor setup', () => {
    it('stores the TOTP secret encrypted while returning the provisioning secret once', async () => {
      const { service, googleVerifier } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-setup',
        email: 'setup@test.com',
        role: 'developer',
        twoFactorEnabled: false,
        twoFactorSecret: null,
        googleId: 'g-setup',
      });
      googleVerifier.verifyRecent.mockResolvedValue({
        email_verified: true,
        sub: 'g-setup',
        email: 'setup@test.com',
      });

      const result = await service.setupTwoFactor('u-setup', { googleIdToken: 'tok' });
      const storedSecret = mockPrisma.user.update.mock.calls[0][0].data.twoFactorSecret;

      expect(result.secret).toEqual(expect.any(String));
      expect(storedSecret).toEqual(expect.stringMatching(/^v1:/));
      expect(storedSecret).not.toBe(result.secret);
      // A step used with an earlier secret must not block the new secret's codes.
      expect(mockPrisma.user.update.mock.calls[0][0].data.twoFactorLastTotpStep).toBeNull();
      expect(googleVerifier.verifyRecent).toHaveBeenCalledWith('tok');
    });

    it('refuses to rotate an enabled TOTP secret without first disabling 2FA', async () => {
      const { service } = makeService();
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'u-2fa',
        email: '2fa@test.com',
        role: 'developer',
        twoFactorEnabled: true,
        twoFactorSecret: 'JBSWY3DPEHPK3PXP',
      });

      await expect(service.setupTwoFactor('u-2fa')).rejects.toThrow(BadRequestException);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('JWT key rotation overlap across all token types', () => {
    const rotatedJwt = new JwtService({
      privateKey: TEST_JWT_PRIVATE_KEY_2,
      publicKey: TEST_JWT_PUBLIC_KEY_2,
      signOptions: {
        algorithm: 'RS256',
        keyid: deriveKeyId(TEST_JWT_PUBLIC_KEY_2),
        expiresIn: '1h',
      },
    });

    it('accepts old-key tokens via JWT_PUBLIC_KEYS on reset, email verification, invite, logout, and refresh', async () => {
      const { service, signupGate } = makeService({
        JWT_PUBLIC_KEYS: `${TEST_JWT_PUBLIC_KEY}\n${TEST_JWT_PUBLIC_KEY_2}`,
      });

      const resetUser = {
        id: 'u-rot',
        email: 'rot@test.com',
        role: 'developer',
        status: 'active',
        passwordHash: '$2a$12$original-hash',
        emailVerified: false,
      };
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);
      mockPrisma.user.update.mockResolvedValue(resetUser);
      mockPrisma.session.updateMany.mockResolvedValue({ count: 1 });

      const resetToken = await rotatedJwt.signAsync({
        sub: resetUser.id,
        action: 'password-reset',
        fp: service.passwordFingerprint(resetUser.passwordHash),
        iss: 'ateva',
        aud: 'password-reset',
      });
      await expect(service.resetPassword(resetToken, 'NewStrongPass123!')).resolves.toMatchObject({
        message: expect.stringContaining('Password reset'),
      });

      const verifyToken = await rotatedJwt.signAsync({
        sub: resetUser.id,
        email: resetUser.email,
        action: 'email-verification',
        iss: 'ateva',
        aud: 'email-verification',
      });
      await expect(service.confirmEmailVerification(verifyToken)).resolves.toMatchObject({
        email: resetUser.email,
      });

      signupGate.assertCanCreateAccount.mockResolvedValueOnce('invited');
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValueOnce({
        id: 'u-inv',
        email: 'invited@test.com',
        role: 'developer',
        status: 'active',
      });
      const inviteToken = await rotatedJwt.signAsync({
        email: 'invited@test.com',
        action: 'signup-invite',
        iss: 'ateva',
        aud: 'signup-invite',
      });
      await expect(
        service.signUp({
          email: 'invited@test.com',
          password: 'StrongPassword123!',
          role: 'developer' as any,
          ageConfirmed: true,
          termsAccepted: true,
          inviteToken,
        }),
      ).resolves.toHaveProperty('accessToken');

      const refreshToken = await rotatedJwt.signAsync({
        sub: resetUser.id,
        role: resetUser.role,
        family: 'fam-1',
        jti: 'sess-rot-1',
        iss: 'ateva',
        aud: ['ateva-client', 'refresh'],
      });
      mockPrisma.session.findUnique.mockResolvedValue({
        id: 'sess-rot-1',
        userId: resetUser.id,
        tokenFamily: 'fam-1',
        tokenHash: service.hashRefreshToken(refreshToken),
      });
      mockPrisma.user.findUnique.mockResolvedValue(resetUser);
      await expect(service.refresh(refreshToken)).resolves.toHaveProperty('accessToken');

      await expect(service.logoutByRefreshToken(refreshToken)).resolves.toEqual({
        loggedOut: true,
      });
    });

    it('rejects tokens missing a kid or signed with a retired key', async () => {
      const { service } = makeService();
      const missingKid = await new JwtService({
        privateKey: TEST_JWT_PRIVATE_KEY,
        publicKey: TEST_JWT_PUBLIC_KEY,
        signOptions: { algorithm: 'RS256', expiresIn: '1h' },
      }).signAsync({
        sub: 'u-1',
        action: 'password-reset',
        fp: 'abc',
        iss: 'ateva',
        aud: 'password-reset',
      });
      const retiredKid = await rotatedJwt.signAsync({
        sub: 'u-1',
        action: 'password-reset',
        fp: 'abc',
        iss: 'ateva',
        aud: 'password-reset',
      });

      await expect(service.resetPassword(missingKid, 'NewStrongPass123!')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.resetPassword(retiredKid, 'NewStrongPass123!')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('GoogleOAuthDto & referral attribution', () => {
    it('rejects string "false" coercion on ageConfirmed/termsAccepted and accepts valid booleans + referrerCode', () => {
      const coercedAttempt = plainToInstance(GoogleOAuthDto, {
        idToken: 'tok',
        ageConfirmed: 'false',
        termsAccepted: 'false',
      });
      const coercedErrors = validateSync(coercedAttempt);
      expect(coercedErrors.some((e) => e.property === 'ageConfirmed')).toBe(true);
      expect(coercedErrors.some((e) => e.property === 'termsAccepted')).toBe(true);

      const validDto = plainToInstance(GoogleOAuthDto, {
        idToken: 'tok',
        ageConfirmed: true,
        termsAccepted: true,
        referrerCode: 'FRIEND01',
      });
      expect(validateSync(validDto)).toHaveLength(0);
    });

    it('records referral attribution on first-time Google signup when referrerCode matches', async () => {
      const { service, googleVerifier } = makeService();
      googleVerifier.verify.mockResolvedValue({
        sub: 'google-ref-1',
        email: 'ref-google@test.com',
        email_verified: true,
        name: 'Referred Google User',
      });
      mockPrisma.user.findUnique
        .mockResolvedValueOnce(null) // findUserByAuthEmail
        .mockResolvedValueOnce(null) // googleId lookup
        .mockResolvedValueOnce(null) // generateReferralCode uniqueness
        .mockResolvedValueOnce({ id: 'u-referrer' }); // referrerCode lookup
      mockPrisma.user.create.mockResolvedValue({
        id: 'u-new-google-ref',
        email: 'ref-google@test.com',
        googleId: 'google-ref-1',
        role: 'developer',
        status: 'active',
      });

      await service.googleOAuth({
        idToken: 'tok',
        role: 'developer' as any,
        ageConfirmed: true,
        termsAccepted: true,
        referrerCode: 'friend01',
      });

      expect(mockPrisma.referral.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          referrerId: 'u-referrer',
          referredId: 'u-new-google-ref',
        }),
      });
    });
  });
});
