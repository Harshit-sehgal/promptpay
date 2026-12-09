import { describe, expect, it } from 'vitest';

import { buildDateRangeFilter } from './date-range';

describe('buildDateRangeFilter', () => {
  it('covers the whole end day for a date-only to', () => {
    expect(buildDateRangeFilter('2026-12-01', '2026-12-08')).toEqual({
      gte: new Date('2026-12-01T00:00:00.000Z'),
      lt: new Date('2026-12-09T00:00:00.000Z'),
    });
  });

  it('keeps an ISO datetime to as an inclusive bound', () => {
    expect(buildDateRangeFilter(undefined, '2026-12-08T10:00:00Z')).toEqual({
      lte: new Date('2026-12-08T10:00:00Z'),
    });
  });

  it('has no span limit unless one is given', () => {
    expect(() => buildDateRangeFilter('2020-01-01', '2026-12-08')).not.toThrow();
    expect(() => buildDateRangeFilter('2020-01-01', '2026-12-08', 30)).toThrow(
      /maximum allowed span/,
    );
  });
});
