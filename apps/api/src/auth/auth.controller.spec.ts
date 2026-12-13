import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';

import { BruteForceGuard } from '../common/guards/brute-force.guard';
import { AuthController } from './auth.controller';
import { deriveKeyId } from './jwt-key-id';

describe('AuthController', () => {
  beforeEach(async () => {
    await BruteForceGuard.resetForTests();
    BruteForceGuard.configureForTests({ nodeEnv: 'test' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes escaped \\n newlines in JWT_PUBLIC_KEY so /auth/public-key matches JWKS kid', () => {
    const pem = '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEF\n-----END PUBLIC KEY-----';
    const escaped = pem.replace(/\n/g, '\\n');
    const controller = new AuthController(
      {} as any,
      {
        get: vi.fn().mockReturnValue(escaped),
      } as any,
    );

    expect(controller.getPublicKey()).toEqual({
      kid: deriveKeyId(pem),
      publicKey: pem,
    });
  });

  it('does not count 2FA step-1 challenges toward BruteForceGuard failure lockouts', async () => {
    const spy = vi.spyOn(BruteForceGuard, 'recordFailure');
    const authService = {
      login: vi
        .fn()
        .mockRejectedValue(
          new UnauthorizedException({ message: '2FA required', twoFactorRequired: true }),
        ),
      googleOAuth: vi
        .fn()
        .mockRejectedValue(
          new UnauthorizedException({ message: '2FA required', twoFactorRequired: true }),
        ),
    };
    const controller = new AuthController(authService as any, { get: vi.fn() } as any);
    const req = { ip: '203.0.113.44', originalUrl: '/api/v1/auth/login' } as any;

    await expect(
      controller.login({ email: 'user@example.com', password: 'secret' } as any, req),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      controller.googleOAuth({ idToken: 'tok' } as any, {
        ...req,
        originalUrl: '/api/v1/auth/google',
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(spy).not.toHaveBeenCalled();

    authService.login.mockRejectedValueOnce(new UnauthorizedException('Invalid 2FA code'));
    await expect(
      controller.login(
        { email: 'user@example.com', password: 'secret', twoFactorToken: '000000' } as any,
        req,
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
