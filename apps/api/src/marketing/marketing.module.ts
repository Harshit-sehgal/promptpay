import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AuditModule } from '../audit/audit.module';
import { EmailModule } from '../email/email.module';
import { WaitlistController } from './waitlist.controller';
import { WaitlistService } from './waitlist.service';
import { WaitlistAdminController } from './waitlist-admin.controller';

@Module({
  imports: [AuditModule, ConfigModule, EmailModule],
  controllers: [WaitlistController, WaitlistAdminController],
  providers: [WaitlistService],
})
export class MarketingModule {}
