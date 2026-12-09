import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { AuditLogQueryDto } from './admin.dto';

describe('AuditLogQueryDto', () => {
  it('rejects a from/to that is not a date instead of passing Invalid Date to Prisma', async () => {
    const dto = plainToInstance(AuditLogQueryDto, { from: 'yesterday', to: '2026-13-45' });
    const props = (await validate(dto)).map((e) => e.property);
    expect(props).toEqual(expect.arrayContaining(['from', 'to']));
  });

  it('accepts ISO dates', async () => {
    const dto = plainToInstance(AuditLogQueryDto, {
      from: '2026-12-01',
      to: '2026-12-08T10:00:00Z',
    });
    expect(await validate(dto)).toEqual([]);
  });
});
