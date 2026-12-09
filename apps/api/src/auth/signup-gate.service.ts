import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../config/prisma.service';
import {
  RUNTIME_CONFIG_KEYS,
  RuntimeConfigService,
} from '../runtime-config/runtime-config.service';
import { normalizeAuthEmail } from './email-normalization';

export type SignupMode = 'open' | 'waitlist';
export type SignupAdmission = 'open' | 'invited';
/** An invited email/password signup was answered with a mailed link. */
export const INVITE_EMAIL_SENT_CODE = 'INVITE_EMAIL_SENT';
/** The signup carried an invite link that is bad, expired or for another email. */
export const INVITE_TOKEN_INVALID_CODE = 'INVITE_TOKEN_INVALID';

export const SIGNUPS_CLOSED_CODE = 'SIGNUPS_CLOSED';

const SIGNUPS_CLOSED_MESSAGE =
  'Ateva is invite-only right now. Join the waitlist and we will email you when your access is ready.';

/** Waitlist statuses whose email may create an account while signups are closed. */
const ADMITTED_STATUSES = new Set(['invited', 'onboarded']);

/**
 * Decides whether a NEW account may be created.
 *
 * During the private beta the product is waitlist-only: `auth.signups.open`
 * defaults to false, and only emails an admin marked `invited` on the waitlist
 * (People CRM) get through. Existing accounts are never affected; callers run
 * this only on the account-creation branch.
 *
 * Every failure is closed. A missing setting, an unreadable switch, or an
 * unreadable waitlist row all refuse creation: an outage must never let a
 * stranger in.
 */
@Injectable()
export class SignupGateService {
  private readonly logger = new Logger(SignupGateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly config: ConfigService,
  ) {}

  /**
   * What the switch means when no operator has set it. Only non-production
   * stacks (tests, CI, sandbox, staging) may default to open; the config
   * schema already refuses the flag in production, and this re-checks it so a
   * schema bypass still cannot open production.
   */
  private defaultOpen(): boolean {
    if (this.config.get<string>('AUTH_SIGNUPS_OPEN_DEFAULT') !== 'true') return false;
    const kind = this.config.get<string>('ATEVA_ENVIRONMENT_KIND') ?? 'development';
    return kind !== 'production';
  }

  async getMode(): Promise<SignupMode> {
    try {
      const open = await this.runtimeConfig.getBoolean(
        RUNTIME_CONFIG_KEYS.AUTH_SIGNUPS_OPEN,
        this.defaultOpen(),
      );
      return open === true ? 'open' : 'waitlist';
    } catch (error) {
      this.logger.warn(`Signup switch unreadable; treating signups as closed: ${String(error)}`);
      return 'waitlist';
    }
  }

  /**
   * Refuse account creation unless signups are open or the email was invited.
   * Returns how the person got in: an `invited` email/password signup has not
   * yet proved it owns the inbox, so the caller must ask it to.
   */
  async assertCanCreateAccount(rawEmail: string): Promise<SignupAdmission> {
    if ((await this.getMode()) === 'open') return 'open';
    const email = typeof rawEmail === 'string' ? normalizeAuthEmail(rawEmail) : '';
    if (email && (await this.isAdmitted(email))) return 'invited';
    throw new ForbiddenException({
      statusCode: 403,
      code: SIGNUPS_CLOSED_CODE,
      message: SIGNUPS_CLOSED_MESSAGE,
    });
  }

  /**
   * Record that an invited person now has an account they proved is theirs:
   * a verified email, or a Google signup (Google verified the address).
   * Best-effort: the account already exists, so a CRM bookkeeping failure must
   * not surface as a failed signup or verification.
   */
  async markOnboarded(rawEmail: string): Promise<void> {
    try {
      await this.prisma.advertiserWaitlist.updateMany({
        where: { email: normalizeAuthEmail(rawEmail), status: 'invited' },
        data: { status: 'onboarded' },
      });
    } catch (error) {
      this.logger.warn(`Could not mark waitlist entry onboarded: ${String(error)}`);
    }
  }

  private async isAdmitted(email: string): Promise<boolean> {
    try {
      const row = await this.prisma.advertiserWaitlist.findUnique({
        where: { email },
        select: { status: true },
      });
      return Boolean(row && ADMITTED_STATUSES.has(row.status));
    } catch (error) {
      this.logger.warn(`Waitlist lookup failed; refusing signup: ${String(error)}`);
      return false;
    }
  }
}
