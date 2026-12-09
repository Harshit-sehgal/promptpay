import { Request } from 'express';
import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CreateFeedbackDto } from './dto/feedback.dto';
import { FeedbackService } from './feedback.service';

/**
 * Public feedback ingestion. OptionalJwtAuthGuard identifies a signed-in
 * sender but never rejects, so a logged-out visitor can still submit feedback. The endpoint-level 5/min
 * throttle (below) is tighter than the global `default` 200 req/min and is the
 * primary rate-limit for this route. The `BruteForceGuard` (global) further
 * catches high-frequency repeat attempts.
 */
@ApiTags('Feedback')
@Controller('feedback')
export class FeedbackController {
  constructor(private service: FeedbackService) {}

  @ApiOperation({ summary: 'Submit feedback' })
  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseGuards(OptionalJwtAuthGuard)
  async submit(@Body() dto: CreateFeedbackDto, @Req() req: Request) {
    const user = (req as { user?: { id?: string; role?: string } | null }).user;
    return this.service.submitFeedback(dto, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
      userId: user?.id ?? null,
      role: user?.role,
    });
  }
}
