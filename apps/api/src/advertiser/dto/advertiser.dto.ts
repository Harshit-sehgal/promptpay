import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import { BidType, depositMinimumMinor, Money } from '@ateva/shared';

import { toBigIntOrOriginal } from '../../common/transforms/bigint.transform';
import { IsBigInt, MinBigInt } from '../../common/validators/bigint.validators';

// Single source of truth: @ateva/shared CURRENCY_POLICY. Keep aligned to
// the shared policy table — otherwise a deposit could be requested for a
// currency the platform doesn't support, and Stripe would silently reject.
const DEPOSIT_CURRENCIES = ['usd', 'eur', 'gbp', 'cad', 'aud', 'inr', 'jpy', 'brl'] as const;

export class CreateProfileDto {
  @ApiProperty()
  @IsString()
  @MaxLength(100)
  companyName!: string;

  @ApiProperty()
  @IsEmail()
  billingEmail!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  websiteUrl?: string;
}

export class CreateCampaignDto {
  @ApiProperty()
  @IsString()
  @MaxLength(100)
  name!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(50)
  category!: string;

  @ApiProperty()
  @IsEnum(BidType)
  bidType!: BidType;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an uppercase ISO 4217 code' })
  currency?: string;

  @ApiProperty()
  @IsBigInt()
  @MinBigInt(1n)
  @Transform(toBigIntOrOriginal)
  bidAmountMinor!: bigint;
  @ApiProperty({ required: false, description: 'Canonical bid as a Money value object.' })
  @IsOptional()
  bid?: Money;

  @ApiProperty()
  @IsBigInt()
  @MinBigInt(1n)
  @Transform(toBigIntOrOriginal)
  budgetTotalMinor!: bigint;
  @ApiProperty({ required: false, description: 'Canonical budget as a Money value object.' })
  @IsOptional()
  budget?: Money;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  @Type(() => Number)
  frequencyCapPerHour?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  frequencyCapPerDay?: number;
}

export class UpdateCampaignDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBigInt()
  @MinBigInt(1n)
  @Transform(toBigIntOrOriginal)
  bidAmountMinor?: bigint;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBigInt()
  @MinBigInt(1n)
  @Transform(toBigIntOrOriginal)
  budgetTotalMinor?: bigint;
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an uppercase ISO 4217 code' })
  currency?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  @Type(() => Number)
  frequencyCapPerHour?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  frequencyCapPerDay?: number;
}

export class CreateCountryTargetingDto {
  @ApiProperty()
  @IsString()
  @MaxLength(2)
  @Matches(/^[A-Za-z]{2}$/, { message: 'countryCode must be a 2-letter ISO country code' })
  countryCode!: string;

  @ApiProperty()
  @IsBoolean()
  include!: boolean;
}

/** Deposit-session body was previously unvalidated raw `{ amountMinor, currency }`
 *  — a zero/negative/float amount could reach Stripe's unit_amount.
 *  This DTO enforces the global integer floor; the per-currency minimum
 *  (see `depositMinimumMinor()` in @ateva/shared) is re-checked in the
 *  controller/service once the currency is normalized, where the dynamic
 *  policy value can be read safely. class-validator's `@Min` takes a static
 *  number, not a per-field-value callback. */
export class CreateDepositSessionDto {
  @ApiProperty()
  @IsBigInt()
  @MinBigInt(BigInt(depositMinimumMinor('USD')), {
    message: (args) =>
      `Minimum deposit is ${depositMinimumMinor(
        (args.object as CreateDepositSessionDto).currency ?? 'USD',
      )} minor units`,
  })
  @Transform(toBigIntOrOriginal)
  amountMinor!: bigint;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsIn(DEPOSIT_CURRENCIES, {
    message: 'Currency must be one of the supported deposit currencies',
  })
  currency?: string;

  /** Optional client-supplied idempotency key. Replaying a request with the
   *  same key returns the same Stripe Checkout session instead of creating
   *  a duplicate. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  idempotencyKey?: string;
}
