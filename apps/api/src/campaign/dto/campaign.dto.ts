import { IsNotEmpty, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import { MAX_AD_MESSAGE_LENGTH } from '@ateva/shared';

export class CreateCreativeDto {
  @ApiProperty()
  @IsString()
  @MaxLength(100)
  title!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(MAX_AD_MESSAGE_LENGTH)
  sponsoredMessage!: string;

  @ApiProperty()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  destinationUrl!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(100)
  displayDomain!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  ctaText?: string;
}

export class UpdateCreativeDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_AD_MESSAGE_LENGTH)
  sponsoredMessage?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  destinationUrl?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  displayDomain?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  ctaText?: string;
}

export class RejectCreativeDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'A non-empty rejection reason is required' })
  @MaxLength(500)
  reason!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  reviewedUpdatedAt?: unknown;
}
