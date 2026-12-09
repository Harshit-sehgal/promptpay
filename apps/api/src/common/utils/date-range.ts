import { BadRequestException } from '@nestjs/common';

/**
 * Reject a query parameter that arrived as anything other than a string.
 *
 * `@Query('to') to?: string` is a compile-time claim, not a runtime guarantee:
 * Express turns a repeated or bracketed parameter (`?to=a&to=b`, `?to[]=a`)
 * into an array, and Nest hands it straight through. The declared type then
 * lies, and `to.includes('T')` silently becomes `Array.prototype.includes`,
 * which tests whether some ELEMENT equals `'T'` rather than whether the string
 * contains a `T`.
 *
 * For `?to[]=2026-01-01T12:00:00Z` that check returns false, so the date-only
 * branch appends another suffix and builds `2026-01-01T12:00:00ZT00:00:00.000Z`
 * — an Invalid Date. `getTime()` is then NaN, `spanDays` is NaN, and
 * `NaN > maxRangeDays` is false, so the A-032 maximum-range guard below is
 * bypassed entirely and an Invalid Date is handed to Prisma.
 */
function requireDateParam(value: unknown, name: 'from' | 'to'): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestException(`'${name}' must be a single date value`);
  }
  return value;
}

/**
 * `createdAt` filter from `from`/`to` query strings. A date-only `to` covers
 * that whole UTC day (`lt` the next midnight); an ISO datetime `to` is `lte`.
 */
export function buildDateRangeFilter(
  fromInput: string | undefined,
  toInput: string | undefined,
  maxRangeDays: number = Number.POSITIVE_INFINITY,
): {
  gte?: Date;
  lte?: Date;
  lt?: Date;
} {
  const from = requireDateParam(fromInput, 'from');
  const to = requireDateParam(toInput, 'to');
  const gte = from ? new Date(from) : undefined;
  const lte = to ? new Date(to) : undefined;
  if (gte && Number.isNaN(gte.getTime())) {
    throw new BadRequestException(`Invalid 'from' date: ${from}`);
  }
  if (lte && Number.isNaN(lte.getTime())) {
    throw new BadRequestException(`Invalid 'to' date: ${to}`);
  }
  const createdAt: {
    gte?: Date;
    lte?: Date;
    lt?: Date;
  } = {};
  if (gte) createdAt.gte = gte;
  if (to) {
    if (to.includes('T')) {
      createdAt.lte = lte;
    } else {
      const toUtc = new Date(`${to}T00:00:00.000Z`);
      // Defence in depth: never let a NaN date reach the span check below or
      // Prisma. A NaN bound makes `spanDays > maxRangeDays` false, which would
      // silently disable the maximum-range limit rather than reject the input.
      if (Number.isNaN(toUtc.getTime())) {
        throw new BadRequestException(`Invalid 'to' date: ${to}`);
      }
      createdAt.lt = new Date(toUtc.getTime() + 24 * 60 * 60 * 1000);
    }
  }
  // Reject report ranges wider than the allowed span (A-032). The effective
  // upper bound is `lte` for ISO datetimes or the next-day `lt` for date-only
  // `to` (inclusive of the whole end day).
  const effectiveTo = createdAt.lte ?? createdAt.lt;
  if (gte && effectiveTo) {
    const spanDays = (effectiveTo.getTime() - gte.getTime()) / (24 * 60 * 60 * 1000);
    if (spanDays > maxRangeDays) {
      throw new BadRequestException(
        `Date range exceeds the maximum allowed span of ${maxRangeDays} days`,
      );
    }
  }
  return createdAt;
}
