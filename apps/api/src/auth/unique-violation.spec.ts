import { describe, expect, it } from 'vitest';

import { Prisma } from '@ateva/db';

import { uniqueViolationIncludes } from './auth-core.trait';

function p2002(meta: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta,
  });
}

describe('uniqueViolationIncludes', () => {
  it('reads the classic engine meta.target array', () => {
    expect(uniqueViolationIncludes(p2002({ target: ['email'] }), 'email')).toBe(true);
    expect(uniqueViolationIncludes(p2002({ target: ['email'] }), 'referral')).toBe(false);
  });

  it('reads a classic constraint-name target', () => {
    expect(uniqueViolationIncludes(p2002({ target: 'users_referral_code_key' }), 'referral')).toBe(
      true,
    );
  });

  // Shape captured from a real Postgres duplicate insert through the pg driver adapter.
  const adapterMeta = {
    modelName: 'User',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '23505',
        originalMessage: 'duplicate key value violates unique constraint "users_email_key"',
        kind: 'UniqueConstraintViolation',
        constraint: { fields: ['email'] },
      },
    },
  };

  it('reads the Prisma 7 driver-adapter constraint fields', () => {
    expect(uniqueViolationIncludes(p2002(adapterMeta), 'email')).toBe(true);
    expect(uniqueViolationIncludes(p2002(adapterMeta), 'referral')).toBe(false);
  });

  it('reads a driver-adapter constraint index name', () => {
    const meta = {
      driverAdapterError: { cause: { constraint: { index: 'users_referral_code_key' } } },
    };
    expect(uniqueViolationIncludes(p2002(meta), 'referral')).toBe(true);
  });

  it('matches nothing when Prisma reports no column at all', () => {
    expect(uniqueViolationIncludes(p2002({}), 'email')).toBe(false);
  });
});
