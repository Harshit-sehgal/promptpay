import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { getErrorCode } from '../common/utils/errors';
import { privacyPseudonym } from '../common/utils/privacy-hash';
import { PrismaService } from '../config/prisma.service';
import {
  EmailMessage,
  EmailService,
  SignupInviteIntent,
  type WaitlistAudience,
  type WaitlistOperatorAlertMeta,
} from './email.service';

/** Result of an attempted queue-backed email send. */
export interface EmailQueueSendResult {
  /**
   * True when the message was sent OR durably queued for retry — i.e. the
   * caller may tell the user it is on its way.
   */
  delivered: boolean;
  /**
   * True when the provider refused permanently and the message was therefore
   * NOT queued. Callers must not promise the user a retry in this case.
   */
  permanent?: boolean;
}

/**
 * Queue-backed transactional email service.
 *
 * Wraps EmailService: it attempts immediate delivery first; if the provider
 * rejects or is unavailable, the rendered message is persisted to the
 * `EmailQueue` table and retried later by EmailQueueCron with exponential
 * backoff.
 *
 * Duplicate messages (same recipient, subject, html, and text) are coalesced
 * into a single pending row via a content-hash unique constraint, so a burst
 * of identical failed emails does not multiply queue depth. The existing retry
 * count is preserved to prevent an attacker from keeping a failing email in
 * the queue indefinitely by repeatedly triggering the same message.
 *
 * This keeps auth flows (verification, password reset) responsive even when
 * the email provider is down, and prevents silent loss of security-critical
 * emails.
 */
@Injectable()
export class EmailQueueService {
  private readonly logger = new Logger(EmailQueueService.name);
  private readonly encryptionKey: Buffer;

  constructor(
    private readonly email: EmailService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    const secret = this.config.get<string>('EMAIL_QUEUE_SECRET');
    if (secret && secret.length >= 32) {
      this.encryptionKey = createHash('sha256').update(secret).digest();
    } else if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'EMAIL_QUEUE_SECRET is required in production and must be at least 32 characters to encrypt queued email payloads.',
      );
    } else {
      // Dev/test deterministic fallback so local tests pass without env churn.
      this.encryptionKey = createHash('sha256')
        .update('ateva-dev-email-queue-secret-32-bytes-min')
        .digest();
    }
  }

  /**
   * Try to send immediately; queue for retry on failure.
   *
   * A PERMANENT rejection is not queued. Queueing one buys nothing — every
   * retry reproduces the same request and the same refusal — and it actively
   * hurts: the row sits in the queue until its TTL, the cron burns attempts
   * against it on exponential backoff, and the operator sees a retry loop
   * rather than the configuration error that caused it. Observed with an
   * unverified sender domain: five identical 403s across four minutes, each
   * logged as a failure to retry, none of which could ever have succeeded.
   */
  async enqueueOrSend(msg: EmailMessage): Promise<EmailQueueSendResult> {
    const result = await this.email.send(msg);
    if (result.delivered) {
      return { delivered: true };
    }
    if (result.permanent) {
      this.logger.error(
        `Email permanently rejected by driver=${result.driver} — not queued. ` +
          'This is a configuration problem, not an outage: verify the EMAIL_FROM sender domain and the provider API key.',
      );
      return { delivered: false, permanent: true };
    }

    // Persist for retry. Use the message TTL to bound stale retries.
    const ttlMs = msg.ttlMs ?? 24 * 60 * 60 * 1000;
    const now = Date.now();
    // Hash the plaintext so duplicate detection works regardless of encryption.
    const contentHash = this.hashContent(msg);
    const nextRetryAt = new Date(now + this.baseDelayMs(0));
    const expiresAt = new Date(now + ttlMs);

    try {
      // Encrypt sensitive payloads at rest so a database-only leak does not
      // expose password-reset or email-verify tokens.
      const encryptedHtml = this.encrypt(msg.html);
      const encryptedText = msg.text ? this.encrypt(msg.text) : null;

      // try create-first, catch P2002 on the contentHash @unique
      // constraint, and fall through to an update that preserves the existing
      // retry-count (backoff clock) + timestamps (expiresAt). The prior
      // findUnique-then-create was a classic TOCTOU: two concurrent
      // enqueueOrSend calls for the same content both saw `null` from
      // findUnique, both attempted create, one hit P2002, and the loser
      // returned a spurious `{ delivered: false }` even though the winner DID
      // queue the message. This creates/catches/re-updates in an atomic flow
      // that always surfaces the fact that the message is durably queued.
      try {
        await this.prisma.emailQueue.create({
          data: {
            to: msg.to,
            subject: msg.subject,
            html: encryptedHtml,
            text: encryptedText,
            contentHash,
            nextRetryAt,
            expiresAt,
          },
        });
      } catch (err) {
        if (getErrorCode(err) !== 'P2002') throw err;
        // Lost the create race — another caller inserted the same contentHash
        // first. Update that row preserving retry count (the loser knows the
        // message IS queued, so no { delivered: false }).
        const existing = await this.prisma.emailQueue.findUniqueOrThrow({
          where: { contentHash },
        });
        const retryDelayMs = this.baseDelayMs(existing.retryCount);
        await this.prisma.emailQueue.update({
          where: { id: existing.id },
          data: {
            html: encryptedHtml,
            text: encryptedText,
            nextRetryAt:
              existing.nextRetryAt < new Date(now + retryDelayMs)
                ? existing.nextRetryAt
                : new Date(now + retryDelayMs),
            expiresAt: existing.expiresAt > expiresAt ? existing.expiresAt : expiresAt,
            lastError: null,
          },
        });
      }

      // The message is durably queued and will be retried by EmailQueueCron.
      return { delivered: true };
    } catch (err) {
      const recipientRef = privacyPseudonym(msg.to.trim().toLowerCase(), 'email-recipient').slice(
        0,
        16,
      );
      this.logger.error(
        `Failed to persist queued email for ${recipientRef}: ${
          err instanceof Error ? err.message : err
        }`,
      );
      return { delivered: false };
    }
  }

  async sendEmailVerification(to: string, token: string): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildEmailVerification(to, token));
  }

  async sendSignupInvite(
    to: string,
    token: string,
    intent: SignupInviteIntent = {},
  ): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildSignupInvite(to, token, intent));
  }

  async sendPasswordReset(to: string, token: string): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildPasswordReset(to, token));
  }

  async sendPasswordChanged(to: string): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildPasswordChanged(to));
  }

  async sendAccountDeleted(to: string): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildAccountDeleted(to));
  }

  async sendPayoutAccountFrozenAlert(
    to: string,
    metadata: {
      provider: string;
      destination: string;
      currency: string;
      actorRole: string;
      reason?: string | null;
      time: string;
    },
  ): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(
      this.email.buildPayoutAccountFrozenAlert(to, {
        provider: metadata.provider,
        destination: metadata.destination,
        currency: metadata.currency,
        actorRole: metadata.actorRole,
        reason: metadata.reason ?? null,
        time: metadata.time,
      }),
    );
  }

  /**
   * Operator alert for money-integrity reconciliation drift. Best-effort
   * (fire-and-forget by callers) so a Resend outage never blocks the cron.
   */
  async sendMoneyIntegrityAlert(
    to: string,
    metadata: {
      severity: 'high' | 'medium';
      time: string;
      globalDiscrepancyByCurrency: Record<string, string>;
      campaignDiscrepancyCount: number;
      negativeDeveloperBalanceCount: number;
    },
  ): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildMoneyIntegrityAlert(to, metadata));
  }

  async sendWaitlistConfirmation(
    to: string,
    audience: WaitlistAudience,
    referralCode?: string,
  ): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildWaitlistConfirmation(to, audience, referralCode));
  }

  async sendWaitlistOperatorAlert(
    to: string,
    meta: WaitlistOperatorAlertMeta,
  ): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildWaitlistOperatorAlert(to, meta));
  }

  async sendWaitlistInvitedNotification(
    to: string,
    audience: WaitlistAudience,
  ): Promise<EmailQueueSendResult> {
    return this.enqueueOrSend(this.email.buildWaitlistInvitedNotification(to, audience));
  }

  /** SHA-256 of the normalized message content for deduplication. */
  private hashContent(msg: EmailMessage): string {
    const payload = `${msg.to.toLowerCase()}|${msg.subject}|${msg.html}|${msg.text ?? ''}`;
    return createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  /** Exponential backoff: 1min, 2min, 4min, 8min, 16min, 32min, 64min, 128min. */
  private baseDelayMs(retryCount: number): number {
    return Math.min(2 ** retryCount, 2 ** 8) * 60_000;
  }

  /** Encrypt a queued payload using AES-256-GCM. */
  encrypt(plaintext: string): string {
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  /** Decrypt a queued payload encrypted with {@link encrypt}. */
  decrypt(ciphertext: string): string {
    if (!ciphertext.startsWith('v1:')) {
      // Rollout compatibility: legacy plaintext rows decrypt to themselves.
      return ciphertext;
    }
    const [, ivHex, tagHex, dataHex] = ciphertext.split(':');
    if (!ivHex || !tagHex || !dataHex) {
      throw new Error('Malformed encrypted email payload');
    }
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const encrypted = Buffer.from(dataHex, 'hex');
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
}
