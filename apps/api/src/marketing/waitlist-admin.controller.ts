import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Roles } from '../common/decorators';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { parseEnumQuery } from '../common/utils/enum-query';
import { parsePaginationParam } from '../common/utils/pagination-query';
import { WAITLIST_SOURCE_FILTERS } from './dto/waitlist.dto';
import { WaitlistService } from './waitlist.service';

/**
 * Admin surface for the advertiser waitlist. Read-only by design: status
 * transitions (`pending → invited/onboarded/declined`) are an operator
 * decision made in the database or a future admin tool, and this listing
 * deliberately omits `ipHash` — the pseudonym exists for spam triage at write
 * time, not for display.
 */
@ApiTags('Admin')
@Controller('admin/waitlist')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'super_admin')
export class WaitlistAdminController {
  constructor(private readonly service: WaitlistService) {}

  @ApiOperation({ summary: 'List advertiser waitlist signups' })
  @Get()
  async list(
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listForAdmin({
      status: parseEnumQuery(
        status,
        ['pending', 'invited', 'onboarded', 'declined'] as const,
        'status',
      ),
      source: parseEnumQuery(source, WAITLIST_SOURCE_FILTERS, 'source'),
      page: parsePaginationParam(page),
      limit: parsePaginationParam(limit),
    });
  }
}
