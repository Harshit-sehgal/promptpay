import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

import { RUNTIME_CONFIG_KEYS } from '../runtime-config/runtime-config.service';
import { createMockRuntimeConfig } from '../runtime-config/runtime-config.test-helper';
import { SignupGateService, SIGNUPS_CLOSED_CODE } from './signup-gate.service';

function makeGate(
  opts: {
    open?: boolean | Error;
    row?: { status: string } | null | Error;
    env?: Record<string, string>;
  } = {},
) {
  // Mirrors RuntimeConfigService.getBoolean: a stored value wins, otherwise the default.
  const getBoolean = vi.fn(async (_key: unknown, defaultValue: boolean) => {
    if (opts.open instanceof Error) throw opts.open;
    return opts.open ?? defaultValue;
  });
  const findUnique = vi.fn(async () => {
    if (opts.row instanceof Error) throw opts.row;
    return opts.row ?? null;
  });
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const prisma = { advertiserWaitlist: { findUnique, updateMany } } as any;
  const runtimeConfig = createMockRuntimeConfig({ getBoolean });
  const config = { get: vi.fn((key: string) => opts.env?.[key]) } as any;
  return {
    gate: new SignupGateService(prisma, runtimeConfig, config),
    getBoolean,
    findUnique,
    updateMany,
  };
}

async function expectClosed(promise: Promise<unknown>) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ForbiddenException);
  const body = (error as ForbiddenException).getResponse() as Record<string, unknown>;
  expect(body.code).toBe(SIGNUPS_CLOSED_CODE);
  expect(String(body.message)).toMatch(/waitlist/i);
}

describe('SignupGateService', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('getMode', () => {
    it('defaults to waitlist when the switch was never set', async () => {
      const { gate, getBoolean } = makeGate();
      await expect(gate.getMode()).resolves.toBe('waitlist');
      // Default must be false (closed); a missing row must never open signups.
      expect(getBoolean).toHaveBeenCalledWith(RUNTIME_CONFIG_KEYS.AUTH_SIGNUPS_OPEN, false);
    });

    it('defaults to open on a non-production stack that opts in', async () => {
      const { gate } = makeGate({
        env: { AUTH_SIGNUPS_OPEN_DEFAULT: 'true', ATEVA_ENVIRONMENT_KIND: 'test' },
      });
      await expect(gate.getMode()).resolves.toBe('open');
    });

    it('never defaults to open in production, even if the flag slipped through', async () => {
      const { gate, getBoolean } = makeGate({
        env: { AUTH_SIGNUPS_OPEN_DEFAULT: 'true', ATEVA_ENVIRONMENT_KIND: 'production' },
      });
      await expect(gate.getMode()).resolves.toBe('waitlist');
      expect(getBoolean).toHaveBeenCalledWith(RUNTIME_CONFIG_KEYS.AUTH_SIGNUPS_OPEN, false);
    });

    it('lets an explicit operator "closed" override an open default', async () => {
      const { gate } = makeGate({
        open: false,
        env: { AUTH_SIGNUPS_OPEN_DEFAULT: 'true', ATEVA_ENVIRONMENT_KIND: 'staging' },
      });
      await expect(gate.getMode()).resolves.toBe('waitlist');
    });

    it('treats any flag value other than "true" as closed', async () => {
      const { gate } = makeGate({
        env: { AUTH_SIGNUPS_OPEN_DEFAULT: 'TRUE', ATEVA_ENVIRONMENT_KIND: 'test' },
      });
      await expect(gate.getMode()).resolves.toBe('waitlist');
    });

    it('reports open when an operator opened signups', async () => {
      const { gate } = makeGate({ open: true });
      await expect(gate.getMode()).resolves.toBe('open');
    });

    it('fails closed when the switch cannot be read', async () => {
      const { gate } = makeGate({ open: new Error('db down') });
      await expect(gate.getMode()).resolves.toBe('waitlist');
    });
  });

  describe('assertCanCreateAccount', () => {
    it('allows anyone while signups are open, without a waitlist lookup', async () => {
      const { gate, findUnique } = makeGate({ open: true });
      await expect(gate.assertCanCreateAccount('new@example.com')).resolves.toBe('open');
      expect(findUnique).not.toHaveBeenCalled();
    });

    it('refuses an email that is not on the waitlist', async () => {
      const { gate } = makeGate({ row: null });
      await expectClosed(gate.assertCanCreateAccount('stranger@example.com'));
    });

    it.each(['pending', 'declined'])('refuses a %s waitlist entry', async (status) => {
      const { gate } = makeGate({ row: { status } });
      await expectClosed(gate.assertCanCreateAccount('waiting@example.com'));
    });

    it.each(['invited', 'onboarded'])('allows an %s waitlist entry', async (status) => {
      const { gate } = makeGate({ row: { status } });
      await expect(gate.assertCanCreateAccount('friend@example.com')).resolves.toBe('invited');
    });

    it('matches the invite on the normalized email', async () => {
      const { gate, findUnique } = makeGate({ row: { status: 'invited' } });
      await gate.assertCanCreateAccount('  Friend@Example.COM ');
      expect(findUnique).toHaveBeenCalledWith({
        where: { email: 'friend@example.com' },
        select: { status: true },
      });
    });

    it('refuses an empty email without a lookup', async () => {
      const { gate, findUnique } = makeGate();
      await expectClosed(gate.assertCanCreateAccount('   '));
      expect(findUnique).not.toHaveBeenCalled();
    });

    it('fails closed when the switch read throws and the email is not invited', async () => {
      const { gate } = makeGate({ open: new Error('db down'), row: null });
      await expectClosed(gate.assertCanCreateAccount('stranger@example.com'));
    });

    it('fails closed when the waitlist lookup throws', async () => {
      const { gate } = makeGate({ row: new Error('db down') });
      await expectClosed(gate.assertCanCreateAccount('friend@example.com'));
    });
  });

  describe('markOnboarded', () => {
    it('moves only an invited row to onboarded', async () => {
      const { gate, updateMany } = makeGate();
      await gate.markOnboarded('Friend@Example.com');
      expect(updateMany).toHaveBeenCalledWith({
        where: { email: 'friend@example.com', status: 'invited' },
        data: { status: 'onboarded' },
      });
    });

    it('never throws, so a CRM write cannot fail a completed signup', async () => {
      const { gate, updateMany } = makeGate();
      updateMany.mockRejectedValueOnce(new Error('db down'));
      await expect(gate.markOnboarded('friend@example.com')).resolves.toBeUndefined();
    });
  });
});
