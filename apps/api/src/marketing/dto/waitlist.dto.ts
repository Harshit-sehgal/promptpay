import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Advertiser waitlist signup (LAUNCH_PLAN Phase 2 step 11).
 *
 * Public and unauthenticated by design — the point is to capture interest
 * before accounts can spend. The endpoint is throttled at 5 req/min (its own
 * guard) and validation is strict: `email` is mandatory and normalized to
 * lowercase in the service; `consent` MUST be true (GDPR marketing consent —
 * a waitlist address may later be emailed); `website` is a honeypot field
 * that real users never fill and bots do (mirrors FeedbackService).
 */
export class CreateWaitlistDto {
  @ApiProperty({ example: 'marketing@example.com' })
  // Trim + lowercase at the DTO boundary so `IsEmail` sees the canonical form
  // (the service re-normalizes defensively for non-pipe callers).
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail({}, { message: 'Email must be valid' })
  @MaxLength(254, { message: 'Email must be at most 254 characters' })
  email!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120, { message: 'Company must be at most 120 characters' })
  company?: string;

  @ApiPropertyOptional({ description: 'ISO 3166-1 alpha-2 country code' })
  @IsOptional()
  @Matches(/^[A-Za-z]{2}$/, { message: 'Country must be a 2-letter ISO code' })
  country?: string;

  /**
   * Who is signing up. Both audiences share the `advertiser_waitlist` table;
   * the service stores this as `source` (`advertisers_page` /
   * `developers_page`). Omitted means advertiser, the original form.
   */
  @ApiPropertyOptional({ enum: ['advertiser', 'developer'], default: 'advertiser' })
  @IsOptional()
  @IsIn(['advertiser', 'developer'], { message: 'Audience must be advertiser or developer' })
  audience?: 'advertiser' | 'developer';

  @ApiProperty({ description: 'GDPR marketing consent; must be true' })
  @IsBoolean()
  consent!: boolean;

  /** Honeypot field. Real users never fill this; bots do. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  website?: string;

  @ApiPropertyOptional({ description: 'Landing UTM source tag' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  utmSource?: string;

  @ApiPropertyOptional({ description: 'Landing UTM medium tag' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  utmMedium?: string;

  @ApiPropertyOptional({ description: 'Landing UTM campaign tag' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  utmCampaign?: string;

  @ApiPropertyOptional({ description: 'Normalized external HTTP referrer (origin + path)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  referrer?: string;

  @ApiPropertyOptional({ description: 'Referral code from a share link (`?ref=`)' })
  @IsOptional()
  @Matches(/^[\w-]{6,32}$/, { message: 'Referral code is not valid' })
  ref?: string;

  @ApiPropertyOptional({ description: 'Cloudflare Turnstile token (required when enabled)' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;
}

/** Anonymous form step. Fixed values only, so the counter table stays tiny. */
export class WaitlistEventDto {
  @ApiProperty({ enum: ['view', 'start'] })
  @IsIn(['view', 'start'])
  step!: 'view' | 'start';

  @ApiProperty({ enum: ['advertiser', 'developer'] })
  @IsIn(['advertiser', 'developer'])
  audience!: 'advertiser' | 'developer';
}

export const WAITLIST_SOURCE_FILTERS = [
  'developer',
  'advertiser',
  'both',
  'developers_page',
  'advertisers_page',
] as const;

export type WaitlistSourceFilter = (typeof WAITLIST_SOURCE_FILTERS)[number];

export function toWaitlistSourceWhere(source: WaitlistSourceFilter): string | { in: string[] } {
  if (source === 'developer') return { in: ['developers_page', 'both'] };
  if (source === 'advertiser') return { in: ['advertisers_page', 'both'] };
  return source;
}

export class WaitlistQueryDto {
  @ApiPropertyOptional({ enum: ['pending', 'invited', 'onboarded', 'declined'] })
  @IsOptional()
  @IsIn(['pending', 'invited', 'onboarded', 'declined'])
  status?: 'pending' | 'invited' | 'onboarded' | 'declined';

  @ApiPropertyOptional({ enum: WAITLIST_SOURCE_FILTERS })
  @IsOptional()
  @IsIn(WAITLIST_SOURCE_FILTERS)
  source?: WaitlistSourceFilter;

  @ApiPropertyOptional({ description: '1-based page (parsed defensively, A-121)' })
  @IsOptional()
  @IsString()
  page?: string;

  @ApiPropertyOptional({ description: 'Page size (parsed defensively, A-121)' })
  @IsOptional()
  @IsString()
  limit?: string;
}
