import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';

import { parseEnumListQuery, parseEnumQuery } from './enum-query';

const STATUSES = ['open', 'reviewing'] as const;

describe('parseEnumQuery', () => {
  it('passes an allowed value through and treats empty as no filter', () => {
    expect(parseEnumQuery('open', STATUSES, 'status')).toBe('open');
    expect(parseEnumQuery(undefined, STATUSES, 'status')).toBeUndefined();
    expect(parseEnumQuery('', STATUSES, 'status')).toBeUndefined();
  });

  it('answers 400 for an unknown value instead of letting Prisma throw a 500', () => {
    expect(() => parseEnumQuery('bogus', STATUSES, 'status')).toThrow(BadRequestException);
  });

  it('checks every entry of a comma-separated list', () => {
    expect(parseEnumListQuery('open, reviewing', STATUSES, 'status')).toEqual([
      'open',
      'reviewing',
    ]);
    expect(parseEnumListQuery(undefined, STATUSES, 'status')).toEqual([]);
    expect(() => parseEnumListQuery('open,bogus', STATUSES, 'status')).toThrow(BadRequestException);
  });
});
