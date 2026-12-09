import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { StepUpRequestDto } from './step-up.dto';

describe('StepUpRequestDto', () => {
  it('accepts a backup code typed in lower case with spaces, like login does', async () => {
    const dto = plainToInstance(StepUpRequestDto, {
      action: 'payout:request',
      token: ' abcd-efgh-jkmn ',
    });
    expect(await validate(dto)).toEqual([]);
    expect(dto.token).toBe('ABCD-EFGH-JKMN');
  });

  it('still accepts a 6-digit TOTP code', async () => {
    const dto = plainToInstance(StepUpRequestDto, { action: 'payout:request', token: '123456' });
    expect(await validate(dto)).toEqual([]);
  });
});
