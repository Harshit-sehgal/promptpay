import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { UpdateSettingsDto } from './dto/developer.dto';

describe('UpdateSettingsDto boolean validation', () => {
  it('rejects string "false" instead of coercing it to boolean true', () => {
    const dto = plainToInstance(UpdateSettingsDto, {
      adsEnabled: 'false',
      waitTelemetryEnabled: 'false',
      quietMode: '0',
    });

    const errors = validateSync(dto);
    const props = errors.map((e) => e.property).sort();
    expect(props).toEqual(['adsEnabled', 'quietMode', 'waitTelemetryEnabled']);
  });

  it('accepts explicit boolean values', () => {
    const dto = plainToInstance(UpdateSettingsDto, {
      adsEnabled: false,
      waitTelemetryEnabled: false,
      quietMode: true,
    });

    expect(validateSync(dto)).toEqual([]);
  });
});
