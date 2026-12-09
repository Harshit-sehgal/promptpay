import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class StepUpRequestDto {
  @ApiProperty({
    description: 'Action the step-up token will be scoped to',
    example: 'payout:request',
  })
  @IsString()
  @MaxLength(64)
  action: string;

  @ApiProperty({ description: 'Current TOTP code or backup code', example: '123456' })
  @IsString()
  // Backup codes are case-insensitive (hashBackupCode upper-cases them), as
  // login and Google sign-in already accept.
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @Matches(/^\d{6}$|^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/, {
    message: 'Token must be a 6-digit TOTP code or a backup code',
  })
  token: string;
}
