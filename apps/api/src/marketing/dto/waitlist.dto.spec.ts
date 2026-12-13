import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { CreateWaitlistDto } from './waitlist.dto';

const base = { email: 'dev@example.com', consent: true };

describe('CreateWaitlistDto audience', () => {
  it.each(['advertiser', 'developer'])('accepts audience %s', async (audience) => {
    const errors = await validate(plainToInstance(CreateWaitlistDto, { ...base, audience }));
    expect(errors).toEqual([]);
  });

  it('accepts a body without audience', async () => {
    const errors = await validate(plainToInstance(CreateWaitlistDto, base));
    expect(errors).toEqual([]);
  });

  it('rejects an unknown audience', async () => {
    const errors = await validate(
      plainToInstance(CreateWaitlistDto, { ...base, audience: 'admin' }),
    );
    expect(errors.some((error) => error.property === 'audience')).toBe(true);
  });

  it('accepts optional UTM and referrer attribution fields and rejects oversized tags', async () => {
    const okErrors = await validate(
      plainToInstance(CreateWaitlistDto, {
        ...base,
        utmSource: 'hackernews',
        utmMedium: 'social',
        utmCampaign: 'waitlist-launch',
        referrer: 'https://news.ycombinator.com/item?id=1',
      }),
    );
    expect(okErrors).toEqual([]);

    const badErrors = await validate(
      plainToInstance(CreateWaitlistDto, { ...base, utmSource: 'x'.repeat(101) }),
    );
    expect(badErrors.some((error) => error.property === 'utmSource')).toBe(true);
  });
});
