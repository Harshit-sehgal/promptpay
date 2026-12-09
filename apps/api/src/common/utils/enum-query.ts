import { BadRequestException } from '@nestjs/common';

/**
 * A list filter such as `?status=` goes straight into a Prisma enum column.
 * An unknown value there made Prisma throw and the request answer 500, so
 * check it against the allowed values first and answer 400 instead.
 */
export function parseEnumQuery<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (raw === undefined || raw === '') return undefined;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  throw new BadRequestException(`Invalid '${name}': expected one of ${allowed.join(', ')}`);
}

/** The comma-separated form (`?status=open,reviewing`). */
export function parseEnumListQuery<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  name: string,
): T[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseEnumQuery(s, allowed, name) as T);
}
