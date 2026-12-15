import { randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Prisma } from '@ateva/db';

import { AuditService } from '../audit/audit.service';
import { privacyPseudonym } from '../common/utils/privacy-hash';
import { PrismaService } from '../config/prisma.service';
import type { WaitlistAudience } from '../email/email.service';
import { EmailQueueService } from '../email/email-queue.service';
import {
  CreateWaitlistDto,
  toWaitlistSourceWhere,
  type WaitlistEventDto,
  type WaitlistSourceFilter,
} from './dto/waitlist.dto';

/**
 * Waitlist ingestion for advertisers and developers.
 *
 * The waitlist captures advertiser interest while billing is closed
 * (LAUNCH_PLAN Phase 2 step 11), and developer interest from the homepage.
 * Both share the `advertiser_waitlist` table, told apart by `source`
 * (`advertisers_page` / `developers_page`); an email is one row whichever
 * audience it joined first. Design rules:
 *
 * - **Idempotent on email.** Re-submission returns the existing row unchanged
 *   (200, `alreadySignedUp: true`) — the status an operator later sets
 *   (`invited`/`onboarded`/`declined`) is never overwritten by a duplicate
 *   signup, and a retried request cannot create a second row.
 * - **PII stays in one table.** The audit trail records targetType
 *   `advertiser_waitlist` + the row id and deliberately omits the email, so
 *   GDPR erasure is a single-row delete plus an indexed audit scrub
 *   (`scripts/erase-waitlist-signup.mjs`).
 * - **Consent is mandatory.** `consent: false` is refused; the stored flag
 *   documents that the address may be contacted.
 */
@Injectable()
export class WaitlistService {
  private readonly logger = new Logger(WaitlistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly emailQueue?: EmailQueueService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async submit(
    dto: CreateWaitlistDto,
    meta: { ip?: string; userAgent?: string },
  ): Promise<{ received: true; alreadySignedUp?: boolean; referralCode?: string }> {
    // Honeypot: a filled `website` field means an automated submitter.
    if (dto.website && dto.website.trim().length > 0) {
      throw new BadRequestException('Spam detected');
    }

    await this.verifyTurnstile(dto.turnstileToken);

    const email = dto.email.trim().toLowerCase();
    if (!email) {
      throw new BadRequestException('Email is required');
    }

    if (dto.consent !== true) {
      throw new BadRequestException('Consent is required before we can add you to the waitlist');
    }

    const audience: WaitlistAudience = dto.audience === 'developer' ? 'developer' : 'advertiser';
    const source = audience === 'developer' ? 'developers_page' : 'advertisers_page';
    const company = cleanTag(dto.company, 120);
    const country = cleanCountry(dto.country);
    const utmSource = cleanTag(dto.utmSource, 100);
    const utmMedium = cleanTag(dto.utmMedium, 100);
    const utmCampaign = cleanTag(dto.utmCampaign, 100);
    const referrer = cleanReferrer(dto.referrer);

    const existing = await this.prisma.advertiserWaitlist.findUnique({
      where: { email },
      select: {
        id: true,
        status: true,
        consent: true,
        source: true,
        company: true,
        country: true,
        utmSource: true,
        utmMedium: true,
        utmCampaign: true,
        referrer: true,
        referralCode: true,
      },
    });
    if (existing) {
      const canUpgradeToBoth =
        (existing.source === 'developers_page' && source === 'advertisers_page') ||
        (existing.source === 'advertisers_page' && source === 'developers_page');
      if (canUpgradeToBoth) {
        const updateData: Prisma.AdvertiserWaitlistUpdateInput = { source: 'both' };
        if (!existing.company && company) updateData.company = company;
        if (!existing.country && country) updateData.country = country;
        if (!existing.utmSource && utmSource) updateData.utmSource = utmSource;
        if (!existing.utmMedium && utmMedium) updateData.utmMedium = utmMedium;
        if (!existing.utmCampaign && utmCampaign) updateData.utmCampaign = utmCampaign;
        if (!existing.referrer && referrer) updateData.referrer = referrer;
        // Rows from before referrals get their share code on this write.
        const referralCode = existing.referralCode ?? newReferralCode();
        if (!existing.referralCode) updateData.referralCode = referralCode;

        await this.prisma.advertiserWaitlist.update({
          where: { id: existing.id },
          data: updateData,
        });
        await this.audit.logStrict({
          actorId: 'anonymous',
          actorRole: 'anonymous',
          action: 'advertiser_waitlist_upgraded',
          targetType: 'advertiser_waitlist',
          targetId: existing.id,
          beforeSnap: { source: existing.source },
          afterSnap: {
            source: 'both',
            addedAudience: audience,
            hasEmail: true,
          },
        });
        await this.dispatchSignupNotifications(email, {
          audience,
          source: 'both',
          company: company ?? existing.company ?? null,
          country: country ?? existing.country ?? null,
          utmSource: utmSource ?? existing.utmSource ?? null,
          utmCampaign: utmCampaign ?? existing.utmCampaign ?? null,
          upgraded: true,
        });
        // Joining the other list is a new signup for that list, so the form
        // shows its success message, not "already on the list".
        return { received: true as const, referralCode };
      }
      // Idempotent by design: a duplicate signup never mutates the row. It
      // gets its share link back so a returning visitor can still share.
      return {
        received: true as const,
        alreadySignedUp: true,
        referralCode: existing.referralCode ?? undefined,
      };
    }

    // An unknown code is ignored: a stale share link must not block a signup.
    const referredById = dto.ref
      ? ((
          await this.prisma.advertiserWaitlist.findUnique({
            where: { referralCode: dto.ref },
            select: { id: true },
          })
        )?.id ?? null)
      : null;
    const referralCode = newReferralCode();

    let row: { id: string };
    try {
      row = await this.prisma.advertiserWaitlist.create({
        data: {
          referralCode,
          referredById,
          email,
          company,
          country,
          consent: true,
          source,
          utmSource,
          utmMedium,
          utmCampaign,
          referrer,
          ipHash: meta.ip ? privacyPseudonym(meta.ip, 'waitlist-ip') : null,
        },
        select: { id: true },
      });
    } catch (error) {
      // Race between the findUnique above and this create: another concurrent
      // submit won the row. Treat it as the duplicate it is. Match on the
      // Prisma error class AND the bare code so driver-adapter envelopes that
      // do not extend the known class cannot re-surface a duplicate as a 500.
      const code = (error as { code?: unknown })?.code;
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') ||
        code === 'P2002'
      ) {
        return { received: true as const, alreadySignedUp: true };
      }
      throw error;
    }

    await this.audit.logStrict({
      actorId: 'anonymous',
      actorRole: 'anonymous',
      action: 'advertiser_waitlist_created',
      targetType: 'advertiser_waitlist',
      targetId: row.id,
      // Deliberately no email here — see class doc. The row id is the
      // correlation key for erasure and operator triage.
      afterSnap: {
        company,
        country,
        consent: true,
        source,
        utmSource,
        utmCampaign,
        hasEmail: true,
        referred: referredById !== null,
        userAgentFamily: coarseUserAgent(meta.userAgent),
      },
    });

    await this.dispatchSignupNotifications(email, {
      audience,
      source,
      company,
      country,
      utmSource,
      utmCampaign,
      upgraded: false,
      referralCode,
    });

    return { received: true as const, referralCode };
  }

  /** Add one to today's (UTC) counter for a form step. Stores nothing about the visitor. */
  async countStep({ step, audience }: WaitlistEventDto): Promise<{ received: true }> {
    const day = new Date(new Date().toISOString().slice(0, 10));
    await this.prisma.waitlistFunnelDaily.upsert({
      where: { day_step_audience: { day, step, audience } },
      create: { day, step, audience, count: 1 },
      update: { count: { increment: 1 } },
    });
    return { received: true };
  }

  /**
   * Admin listing (GET /admin/waitlist). Narrow select: never ipHash — the
   * pseudonym exists for write-time spam triage, not display. Bounded
   * pagination with the defensive A-121 parsing applied at the controller.
   */
  async listForAdmin(opts: {
    status?: 'pending' | 'invited' | 'onboarded' | 'declined';
    source?: WaitlistSourceFilter;
    page?: number;
    limit?: number;
  }) {
    const take = Math.min(100, opts.limit ?? 50);
    const skip = Math.max(0, ((opts.page ?? 1) - 1) * take);
    const where: Prisma.AdvertiserWaitlistWhereInput = {};
    if (opts.status) where.status = opts.status;
    if (opts.source) where.source = toWaitlistSourceWhere(opts.source);

    const [rows, total] = await Promise.all([
      this.prisma.advertiserWaitlist.findMany({
        where,
        select: {
          id: true,
          email: true,
          company: true,
          country: true,
          status: true,
          consent: true,
          source: true,
          utmSource: true,
          utmMedium: true,
          utmCampaign: true,
          referrer: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take,
        skip,
      }),
      this.prisma.advertiserWaitlist.count({ where }),
    ]);

    return { rows, total, page: opts.page ?? 1, limit: take };
  }

  /** Best-effort confirmation + operator alerts; never fails the signup request. */
  private async dispatchSignupNotifications(
    email: string,
    meta: {
      audience: WaitlistAudience;
      source: string;
      company: string | null;
      country: string | null;
      utmSource: string | null;
      utmCampaign: string | null;
      upgraded: boolean;
      referralCode?: string;
    },
  ): Promise<void> {
    const tasks: Array<Promise<unknown>> = [];

    if (!meta.upgraded && this.emailQueue) {
      tasks.push(this.emailQueue.sendWaitlistConfirmation(email, meta.audience, meta.referralCode));
    }

    const notifyEmail = this.config?.get<string>('WAITLIST_NOTIFY_EMAIL')?.trim();
    if (notifyEmail && this.emailQueue) {
      tasks.push(
        this.emailQueue.sendWaitlistOperatorAlert(notifyEmail, {
          audience: meta.audience,
          source: meta.source,
          company: meta.company,
          country: meta.country,
          utmSource: meta.utmSource,
          utmCampaign: meta.utmCampaign,
          upgraded: meta.upgraded,
        }),
      );
    }

    const webhookUrl = this.config?.get<string>('WAITLIST_NOTIFY_WEBHOOK_URL')?.trim();
    if (webhookUrl) {
      tasks.push(this.sendOperatorWebhook(webhookUrl, meta));
    }

    if (tasks.length === 0) return;

    try {
      const settled = await Promise.allSettled(tasks);
      for (const outcome of settled) {
        if (outcome.status === 'rejected') {
          this.logger.warn(
            `Waitlist notification failed: ${
              outcome.reason instanceof Error ? outcome.reason.name : 'UnknownError'
            }`,
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `Waitlist notification dispatch error: ${err instanceof Error ? err.name : 'UnknownError'}`,
      );
    }
  }

  /** Sends a PII-free summary ping to a Slack/Discord/generic webhook. */
  /**
   * Cloudflare Turnstile bot check. Off while `TURNSTILE_SECRET_KEY` is unset
   * (dev, test, and any deploy that has not enabled it). Once set, a missing,
   * rejected or unverifiable token refuses the signup: fail closed.
   */
  private async verifyTurnstile(token: string | undefined): Promise<void> {
    const secret = this.config?.get<string>('TURNSTILE_SECRET_KEY')?.trim();
    if (!secret) return;
    if (!token?.trim()) {
      throw new BadRequestException('Bot check required. Please complete it and try again.');
    }
    let success = false;
    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: new URLSearchParams({ secret, response: token.trim() }),
        signal: AbortSignal.timeout(5_000),
      });
      const body = (await res.json()) as { success?: unknown };
      success = res.ok && body.success === true;
    } catch (err) {
      this.logger.warn(
        `Turnstile verification error: ${err instanceof Error ? err.name : 'UnknownError'}`,
      );
    }
    if (!success) {
      throw new BadRequestException('Bot check failed. Please try again.');
    }
  }

  private async sendOperatorWebhook(
    webhookUrl: string,
    meta: {
      audience: WaitlistAudience;
      source: string;
      company: string | null;
      country: string | null;
      utmSource: string | null;
      utmCampaign: string | null;
      upgraded: boolean;
    },
  ): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(webhookUrl);
    } catch {
      return;
    }
    const prod = this.config?.get<string>('NODE_ENV') === 'production';
    const schemeOk = prod
      ? parsed.protocol === 'https:'
      : parsed.protocol === 'https:' || parsed.protocol === 'http:';
    if (!schemeOk || parsed.username || parsed.password) return;

    const webBaseUrl = this.config?.get<string>('WEB_BASE_URL') ?? 'http://localhost:3000';
    const adminUrl = `${webBaseUrl.replace(/\/+$/, '')}/admin/people?tab=waitlist`;
    const actionLabel = meta.upgraded
      ? `Waitlist lead added ${meta.audience} interest`
      : `New Ateva waitlist signup (${meta.audience})`;
    const parts = [actionLabel];
    if (meta.company) parts.push(`company=${meta.company}`);
    if (meta.country) parts.push(`country=${meta.country}`);
    if (meta.utmSource) parts.push(`utm=${meta.utmSource}`);
    if (meta.utmCampaign) parts.push(`campaign=${meta.utmCampaign}`);
    const summaryText = `${parts.join(' · ')} — open ${adminUrl}`;

    const res = await fetch(webhookUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(3_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'waitlist.signup',
        text: summaryText,
        content: summaryText,
        audience: meta.audience,
        source: meta.source,
        company: meta.company,
        country: meta.country,
        utmSource: meta.utmSource,
        utmCampaign: meta.utmCampaign,
        upgraded: meta.upgraded,
        adminUrl,
      }),
    });
    if (!res.ok) {
      this.logger.warn(`Waitlist webhook returned HTTP ${res.status}`);
    }
  }
}

/** 72 random bits, URL-safe: 12 characters for a `?ref=` share link. */
function newReferralCode(): string {
  return randomBytes(9).toString('base64url');
}

function cleanTag(raw: string | undefined, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim()
    .slice(0, max);
  return cleaned.length > 0 ? cleaned : null;
}

function cleanCountry(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : null;
}

function cleanReferrer(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.origin}${parsed.pathname}`.slice(0, 200);
  } catch {
    return null;
  }
}

function coarseUserAgent(userAgent?: string): string | undefined {
  if (!userAgent) return undefined;
  if (/Firefox/i.test(userAgent)) return 'Firefox';
  if (/Edg/i.test(userAgent)) return 'Edge';
  if (/Chrome|Chromium/i.test(userAgent)) return 'Chromium';
  if (/Safari/i.test(userAgent)) return 'Safari';
  return 'Other';
}
