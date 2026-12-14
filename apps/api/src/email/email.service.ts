import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { privacyPseudonym } from '../common/utils/privacy-hash';

/** HTML-escape dynamic values interpolated into transactional email
 * bodies so admin-set reason strings and operator-supplied metadata cannot
 * inject script or markup into emails. Escapes the standard five XML entities
 * plus the single-quote character (ASCII apostrophe) for attribute-safe use. */
function htmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Minimal RFC-5321 recipient guard: rejects CR/LF (header smuggling for any
 * provider with an SMTP bridge), commas (multi-recipient disguise), and
 * requires exactly one `@` with non-empty local-part and dotted host. This
 * is a defensive backstop, not a full RFC parser — user-facing signup/login
 * `to` values are already validated by class-validator `@IsEmail()` at the
 * DTO boundary. Several internal paths (OPS_ALERT_EMAIL config, admin-emailed
 * payout notices) reach `send()` without DTO validation.
 */
function isValidEmailRecipient(value: string): boolean {
  if (!value || value.length > 254) return false;
  if (/[\r\n,]/.test(value)) return false;
  const atIndex = value.indexOf('@');
  if (atIndex < 1 || atIndex === value.length - 1) return false;
  if (value.indexOf('@', atIndex + 1) !== -1) return false; // exactly one '@'
  const host = value.slice(atIndex + 1);
  if (!host || !host.includes('.')) return false;
  if (host.startsWith('.') || host.endsWith('.')) return false;
  return true;
}

/** The choices a waitlisted signup made, carried through its invite link. */
export interface SignupInviteIntent {
  role?: string;
  referrerCode?: string;
}

export type WaitlistAudience = 'developer' | 'advertiser';

export interface WaitlistOperatorAlertMeta {
  audience: WaitlistAudience;
  source: string;
  company?: string | null;
  country?: string | null;
  utmSource?: string | null;
  utmCampaign?: string | null;
  upgraded?: boolean;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** Optional per-message TTL (ms) bounding how long a failed send may be retried from the queue. */
  ttlMs?: number;
}

export interface EmailSendResult {
  delivered: boolean;
  driver: string;
  /**
   * True when the provider refused in a way that retrying cannot fix — an
   * unverified sender domain, a revoked key, a malformed recipient. The queue
   * uses this to avoid backing off for 24h against a rejection that will be
   * identical every time, which hides a configuration error as a transient
   * blip. Absent or false means "worth retrying".
   */
  permanent?: boolean;
}

/**
 * Provider-agnostic transactional email service.
 *
 * Drivers (selected via EMAIL_DRIVER env):
 *  - `console` (default) — logs the message; no network calls. Safe for dev/test.
 *  - `resend`  — sends via the Resend HTTP API (requires RESEND_API_KEY).
 *
 * Sending is intentionally non-throwing: a transient email failure must never
 * fail the surrounding request. Callers get `{delivered}` and failures are logged.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly driver: string;
  private readonly from: string;
  private readonly webBaseUrl: string;
  private readonly resendApiKey: string;
  private readonly providerTimeoutMs: number;

  constructor(private config: ConfigService) {
    this.driver = this.config.get<string>('EMAIL_DRIVER', 'console');
    this.from = this.config.get<string>('EMAIL_FROM', 'Ateva <no-reply@ateva.dev>');
    this.webBaseUrl = this.config.get<string>('WEB_BASE_URL', 'http://localhost:3000');
    this.resendApiKey = this.config.get<string>('RESEND_API_KEY', '');
    this.providerTimeoutMs = this.config.get<number>('EMAIL_PROVIDER_TIMEOUT_MS', 10_000);

    if (this.driver === 'resend' && !this.resendApiKey) {
      this.logger.warn(
        'EMAIL_DRIVER=resend but RESEND_API_KEY is not set — falling back to console driver',
      );
      this.driver = 'console';
    }

    // Production fail-closed: the console driver logs full email bodies to
    // stdout/server-log aggregation. For password resets and email-verify
    // links this is an instant account-takeover vector — anyone with log
    // access would capture live reset tokens and verify any account. Refuse
    // to silently fall back to console-logging in a production deploy.
    //
    // Note: we do NOT consult `this.driver === 'console'` because the
    // resend-misconfigured branch above may have just downgraded us there.
    // The intent check is explicit: in production, only explicitly-non-console
    // drivers contribute password-reset/verify code flows.
    if (process.env.NODE_ENV === 'production') {
      if (this.driver === 'console') {
        throw new Error(
          'EMAIL_DRIVER=console is not allowed in production — it logs email bodies ' +
            '(including password-reset and email-verify tokens) to stdout. Set ' +
            'EMAIL_DRIVER=resend with RESEND_API_KEY, or EMAIL_DRIVER to another ' +
            'non-console transport.',
        );
      }
      // The `EMAIL_FROM` default `Ateva <no-reply@ateva.dev>` uses a
      // `.dev` TLD domain that has HSTS preloading enforced by browsers and
      // most major mail providers. Email sent from this address would be
      // silently flagged by SPF/DKIM checks for any production domain that
      // doesn't literally match the `.dev` suffix. Three-hour password-reset
      // windows burn expensively on this.
      if (this.from === 'Ateva <no-reply@ateva.dev>' && !process.env.EMAIL_FROM) {
        throw new Error(
          'EMAIL_FROM must be set in production — the dev default ' +
            '"Ateva <no-reply@ateva.dev>" uses a .dev TLD that breaks ' +
            'SPF/DKIM for any real production domain. Set EMAIL_FROM to a sender ' +
            'address on your production apex domain.',
        );
      }
      // Same WEB_BASE_URL guard — a dev default would silently produce
      // non-functional password-reset and email-verification links.
      if (this.webBaseUrl === 'http://localhost:3000' && !process.env.WEB_BASE_URL) {
        throw new Error(
          'WEB_BASE_URL must be set in production — the dev default ' +
            'http://localhost:3000 produces password-reset and email-verify links that do not function. Set WEB_BASE_URL to your production web URL.',
        );
      }
    }
  }

  async send(msg: EmailMessage): Promise<EmailSendResult> {
    const recipientRef = privacyPseudonym(msg.to.trim().toLowerCase(), 'email-recipient').slice(
      0,
      16,
    );
    // Defensive recipient validation. User-facing `to` values (signup,
    // password-reset) are already gated by class-validator @IsEmail() at the
    // DTO boundary, but several internal paths (OPS_ALERT_EMAIL config,
    // admin-emailed account user.email payout notices) reach this method
    // without DTO validation. Reject anything that isn't a single RFC-5321
    // atom — no CR/LF (header smuggling for providers with legacy SMTP
    // bridges), no commas (multi-recipient disguise), exactly one '@', and
    // a local-part/host that aren't empty. Returning delivered=false (rather
    // than throwing) preserves the non-throwing contract documented above.
    const trimmedTo = msg.to.trim();
    if (!isValidEmailRecipient(trimmedTo)) {
      this.logger.error(
        `Refusing to send email with invalid recipient recipientRef=${recipientRef} (validation failed)`,
      );
      return { delivered: false, driver: this.driver, permanent: true };
    }
    // Final defensive check — even if a future misconfiguration slipped past
    // the constructor (e.g. ENV toggled at runtime via a test), never log a
    // production email body. Use delivered=false so callers can react.
    if (process.env.NODE_ENV === 'production' && this.driver === 'console') {
      this.logger.error(
        `Refusing to send production email via console driver recipientRef=${recipientRef}. ` +
          'This would log password-reset/verify tokens to stdout.',
      );
      return { delivered: false, driver: 'console', permanent: true };
    }
    try {
      switch (this.driver) {
        case 'resend':
          return await this.sendViaResend(msg);
        case 'console':
        default:
          this.logger.log(`[console email] recipientRef=${recipientRef} subject="${msg.subject}"`);
          return { delivered: true, driver: 'console' };
      }
    } catch (err) {
      this.logger.error(
        `Email delivery failed (driver=${this.driver}, recipientRef=${recipientRef}): ${
          err instanceof Error ? err.name : 'UnknownError'
        }`,
      );
      return { delivered: false, driver: this.driver };
    }
  }

  /** Build the email-verification message (24h token) without sending. */
  buildEmailVerification(to: string, token: string): EmailMessage {
    const link = `${this.webBaseUrl}/auth/verify-email?token=${encodeURIComponent(token)}`;
    return {
      to,
      subject: 'Verify your Ateva email',
      // Never "ignore this email": during the invite-only beta someone who
      // knows an invited address can sign up with it first. This mail is how
      // the real owner finds out, and a reset is how they take the account.
      text: `Verify your email address by opening this link (valid for 24 hours):\n\n${link}\n\nDid not create this Ateva account? Do not verify it. Someone may have signed up with your address: reset the password at ${this.webBaseUrl}/auth/forgot-password to take the account over, which signs everyone else out.`,
      // Queue retention must not outlive the 24h verification token.
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        'Verify your email',
        `<p>Confirm this email address for your Ateva account. The link is valid for <strong>24 hours</strong>.</p>`,
        link,
        'Verify email',
        'Did not create this Ateva account? Do not verify it. Someone may have signed up with your address: use “Forgot password” on the sign-in page to take the account over, which signs everyone else out.',
      ),
    };
  }

  /** Email verification link (24h token) */
  async sendEmailVerification(to: string, token: string): Promise<EmailSendResult> {
    return this.send(this.buildEmailVerification(to, token));
  }

  /**
   * Waitlist beta: the link that lets an invited inbox create its account.
   * Only someone who can read this inbox can finish the signup.
   */
  buildSignupInvite(to: string, token: string, intent: SignupInviteIntent = {}): EmailMessage {
    // Carry the signup's own choices, or the link opens a developer signup with
    // no referrer. The signup page reads `role` and `ref` (resolveSignupIntent).
    const params = new URLSearchParams({ invite: token });
    if (intent.role) params.set('role', intent.role);
    if (intent.referrerCode) params.set('ref', intent.referrerCode);
    const link = `${this.webBaseUrl}/auth/signup?${params}`;
    return {
      to,
      subject: 'Finish creating your Ateva account',
      text: `You are invited to the Ateva beta. Finish creating your account by opening this link (valid for 24 hours):\n\n${link}\n\nDid not ask for this? No account exists yet, and none will unless this link is used.`,
      // Queue retention must not outlive the 24h invite token.
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        'Finish creating your account',
        `<p>You are invited to the Ateva beta. The link is valid for <strong>24 hours</strong>.</p>`,
        link,
        'Create my account',
        'Did not ask for this? No account exists yet, and none will unless this link is used.',
      ),
    };
  }

  /** Build the password-reset message (1h token) without sending. */
  buildPasswordReset(to: string, token: string): EmailMessage {
    const link = `${this.webBaseUrl}/auth/reset-password?token=${encodeURIComponent(token)}`;
    return {
      to,
      subject: 'Reset your Ateva password',
      text: `Reset your Ateva password by opening this link (valid for 1 hour):\n\n${link}\n\nIf you did not request a password reset, you can ignore this email.`,
      // Queue retention must not outlive the 1h reset token.
      ttlMs: 60 * 60 * 1000,
      html: this.layout(
        'Reset your password',
        `<p>We received a request to reset your Ateva password. The link is valid for <strong>1 hour</strong>.</p>`,
        link,
        'Reset password',
        'If you did not request a password reset, you can safely ignore this email. Your password will not change.',
      ),
    };
  }

  /** Password reset link (1h token) */
  async sendPasswordReset(to: string, token: string): Promise<EmailSendResult> {
    return this.send(this.buildPasswordReset(to, token));
  }

  /** Build the password-changed notification (no token) without sending. */
  buildPasswordChanged(to: string): EmailMessage {
    return {
      to,
      subject: 'Your Ateva password was changed',
      text: 'Your Ateva password was just changed and all active sessions were signed out. If this was not you, reset your password immediately and contact support.',
      // Security notifications are time-sensitive; bound queue retention.
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        'Password changed',
        `<p>Your Ateva password was just changed and all active sessions were signed out.</p>`,
        null,
        null,
        'If this was not you, reset your password immediately and contact support.',
      ),
    };
  }

  /** Security notification after a successful password change */
  async sendPasswordChanged(to: string): Promise<EmailSendResult> {
    return this.send(this.buildPasswordChanged(to));
  }

  /** Build the account-deleted confirmation (no token) without sending. */
  buildAccountDeleted(to: string): EmailMessage {
    return {
      to,
      subject: 'Your Ateva account has been deleted',
      text:
        'Your Ateva account has been permanently deleted. Your personal information has been anonymized ' +
        'and all active sessions and API keys have been revoked. If this was not you, contact support immediately.',
      // Account-deletion confirmations are time-sensitive; bound queue retention.
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        'Account deleted',
        `<p>Your Ateva account has been <strong>permanently deleted</strong>. Your personal information has been anonymized and all active sessions and API keys have been revoked.</p>`,
        null,
        null,
        'If this was not you, contact support immediately.',
      ),
    };
  }

  /** Confirmation that an account was deleted and its PII anonymized */
  async sendAccountDeleted(to: string): Promise<EmailSendResult> {
    return this.send(this.buildAccountDeleted(to));
  }

  /** Build an operator-freeze-of-payout-account alert (no token) without sending.
   *
   * Mirrors the security-alert pattern (no reset link, no token, just informative
   * copy). The EmailMessage is renderer-agnostic — same path is used for the
   * "console" driver in dev and the Resend driver in prod. The `time` is
   * included so the recipient can cross-check against their own login/2FA log.
   */
  buildPayoutAccountFrozenAlert(
    to: string,
    metadata: {
      provider: string;
      destination: string;
      currency: string;
      actorRole: string;
      reason?: string | null;
      time: string;
    },
  ): EmailMessage {
    // Truncate the destination for privacy — a PayPal/Wise recipient email
    // is PII and may include the user's name. Stripe `acct_*` IDs are not PII
    // (operator-known, no recipient info) so show those in full. Manual
    // destinations (operator-set reference) are also shown in full.
    const isStripeConnect = metadata.provider === 'stripe_connect';
    const isEmailDestination =
      !isStripeConnect &&
      (metadata.provider === 'paypal_email' ||
        metadata.provider === 'paypal_payouts' ||
        metadata.provider === 'wise');
    const displayedDestination = isEmailDestination
      ? `${metadata.destination.slice(0, 3)}***@${metadata.destination.split('@')[1] ?? ''}`
      : metadata.destination;
    return {
      to,
      subject: 'Your Ateva payout account was frozen by an operator',
      text:
        `Your Ateva payout account was frozen by an operator (${metadata.actorRole}).

` +
        `Provider: ${metadata.provider}
` +
        `Destination: ${displayedDestination}
` +
        `Currency: ${metadata.currency}
` +
        (metadata.reason
          ? `Reason: ${metadata.reason}
`
          : '') +
        `Time: ${metadata.time}

` +
        'Any future payout requests using this account will fail until an operator unfreezes it. ' +
        'If this was not authorized, contact support immediately.',
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        'Payout account frozen',
        // HTML-escape admin-supplied metadata (actorRole, reason,
        // provider, currency, destination, time) before interpolating into
        // the email body. `reason` is the highest-risk field (free-form
        // admin input), but all named fields get escaped as a defence-in-
        // depth measure — a future caller that passes a user-supplied value
        // into a field currently set from enums won't silently re-open this.
        `<p>Your Ateva payout account was frozen by an operator (<strong>${htmlEscape(metadata.actorRole)}</strong>) on <strong>${htmlEscape(metadata.time)}</strong>.</p>` +
          `<ul>` +
          `<li><strong>Provider:</strong> ${htmlEscape(metadata.provider)}</li>` +
          `<li><strong>Destination:</strong> ${htmlEscape(displayedDestination)}</li>` +
          `<li><strong>Currency:</strong> ${htmlEscape(metadata.currency)}</li>` +
          (metadata.reason
            ? `<li><strong>Reason:</strong> ${htmlEscape(metadata.reason)}</li>`
            : '') +
          `</ul>` +
          `<p>Any future payout requests using this account will fail with HTTP 403 ("frozen by operator") until an admin unfreezes it.</p>`,
        null,
        null,
        'If this was not authorized, contact support immediately.',
      ),
    };
  }

  /** Security alert sent when an admin freezes the recipient's payout account. */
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
  ): Promise<EmailSendResult> {
    return this.send(
      this.buildPayoutAccountFrozenAlert(to, {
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
   * Operator alert sent when the continuous money-integrity monitor detects a
   * ledger reconciliation discrepancy. This is the out-of-band channel that
   * surfaces drift to an operator who is not tailing server logs — the
   * difference between "we can manually check the books" and "the system
   * pages us when the books don't balance."
   */
  buildMoneyIntegrityAlert(
    to: string,
    metadata: {
      severity: 'high' | 'medium';
      time: string;
      globalDiscrepancyByCurrency: Record<string, string>;
      campaignDiscrepancyCount: number;
      negativeDeveloperBalanceCount: number;
    },
  ): EmailMessage {
    const currencyLines = Object.entries(metadata.globalDiscrepancyByCurrency)
      .map(([c, diff]) => `${c}: ${diff}`)
      .join('\n');
    return {
      to,
      subject: `[${metadata.severity.toUpperCase()}] Ateva money-integrity discrepancy detected`,
      text:
        `The money-integrity monitor detected a ledger reconciliation discrepancy at ${metadata.time}.\n\n` +
        `Severity: ${metadata.severity}\n` +
        `Campaign discrepancies: ${metadata.campaignDiscrepancyCount}\n` +
        `Negative developer balances: ${metadata.negativeDeveloperBalanceCount}\n\n` +
        `Global discrepancy by currency (minor units):\n${currencyLines}\n\n` +
        `Investigate immediately via the admin /operations page. Do NOT auto-correct — the report is read-only by design.`,
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        'Money-integrity discrepancy detected',
        `<p>The money-integrity monitor detected a ledger reconciliation discrepancy at <strong>${htmlEscape(metadata.time)}</strong>.</p>` +
          `<ul>` +
          `<li><strong>Severity:</strong> ${htmlEscape(metadata.severity)}</li>` +
          `<li><strong>Campaign discrepancies:</strong> ${String(metadata.campaignDiscrepancyCount)}</li>` +
          `<li><strong>Negative developer balances:</strong> ${String(metadata.negativeDeveloperBalanceCount)}</li>` +
          `</ul>` +
          `<p><strong>Global discrepancy by currency (minor units):</strong></p>` +
          `<pre>${htmlEscape(currencyLines)}</pre>` +
          `<p>Investigate immediately via the admin /operations page. Do NOT auto-correct — the report is read-only by design.</p>`,
        null,
        null,
        'This is an automated alert from the Ateva money-integrity monitor.',
      ),
    };
  }

  /** Confirmation sent to a visitor right after joining the waitlist. */
  buildWaitlistConfirmation(
    to: string,
    audience: WaitlistAudience,
    referralCode?: string,
  ): EmailMessage {
    const isAdvertiser = audience === 'advertiser';
    // Codes are base64url; anything else is dropped rather than put in HTML.
    const shareUrl =
      referralCode && /^[\w-]{6,32}$/.test(referralCode)
        ? `${this.webBaseUrl}/?ref=${referralCode}`
        : null;
    const shareText = shareUrl
      ? `\n\nInvites go out first to people who bring others in. Your share link:\n${shareUrl}`
      : '';
    const shareHtml = shareUrl
      ? `<p>Invites go out first to people who bring others in. Your share link:<br><a href="${shareUrl}">${shareUrl}</a></p>`
      : '';
    const ctaUrl = isAdvertiser ? `${this.webBaseUrl}/advertisers` : `${this.webBaseUrl}/desktop`;
    const ctaLabel = isAdvertiser ? 'View sponsor details' : 'Explore Ateva';
    const subject = isAdvertiser
      ? 'You are on the Ateva sponsor waitlist'
      : 'You are on the Ateva waitlist';
    const headline = isAdvertiser ? 'On the sponsor waitlist' : 'On the waitlist';
    const text = isAdvertiser
      ? `You are on the Ateva sponsor waitlist.\n\nBilling is closed during the private beta. We will email you when advertising availability opens.\n\n${ctaUrl}`
      : `You are on the Ateva developer waitlist.\n\nWe will email you when private beta access is ready.${shareText}\n\n${ctaUrl}`;
    const bodyHtml = isAdvertiser
      ? '<p>You are on the Ateva sponsor waitlist.</p><p>Billing is closed during the private beta. We will email this address when sponsor availability opens.</p>'
      : `<p>You are on the Ateva waitlist.</p><p>We will email this address when your private beta invite is ready.</p>${shareHtml}`;

    return {
      to,
      subject,
      text,
      ttlMs: 72 * 60 * 60 * 1000,
      html: this.layout(
        headline,
        bodyHtml,
        ctaUrl,
        ctaLabel,
        'You received this email because you joined the Ateva waitlist.',
      ),
    };
  }

  /**
   * Operator notification for a waitlist signup or dual-audience upgrade.
   * Never includes the subscriber email address so PII stays solely in `advertiser_waitlist`.
   */
  buildWaitlistOperatorAlert(to: string, meta: WaitlistOperatorAlertMeta): EmailMessage {
    const audienceLabel = meta.audience === 'advertiser' ? 'advertiser' : 'developer';
    const subject = meta.upgraded
      ? `Ateva waitlist signup added ${audienceLabel} interest`
      : `New Ateva waitlist signup (${audienceLabel})`;
    const crmUrl = `${this.webBaseUrl}/admin/people?tab=waitlist`;
    const rows: Array<[string, string]> = [
      ['Audience', audienceLabel],
      ['Source', meta.source],
    ];
    if (meta.company) rows.push(['Company', meta.company]);
    if (meta.country) rows.push(['Country', meta.country]);
    if (meta.utmSource) rows.push(['UTM source', meta.utmSource]);
    if (meta.utmCampaign) rows.push(['UTM campaign', meta.utmCampaign]);

    const textLines = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
    const htmlItems = rows
      .map(([k, v]) => `<li><strong>${htmlEscape(k)}:</strong> ${htmlEscape(v)}</li>`)
      .join('');

    return {
      to,
      subject,
      text: `${subject}.\n\n${textLines}\n\nOpen People CRM: ${crmUrl}`,
      ttlMs: 24 * 60 * 60 * 1000,
      html: this.layout(
        meta.upgraded ? 'Waitlist audience added' : 'New waitlist signup',
        `<p>${htmlEscape(subject)}.</p><ul>${htmlItems}</ul>`,
        crmUrl,
        'Open People CRM',
        'Waitlist email addresses remain inside Admin People CRM.',
      ),
    };
  }

  /**
   * Notifies a waitlisted person when an operator marks them `invited`.
   * Sends them to the signup page where Google sign-in or email invite verification completes onboarding.
   */
  buildWaitlistInvitedNotification(to: string, audience: WaitlistAudience): EmailMessage {
    const roleParam = audience === 'advertiser' ? 'advertiser' : 'developer';
    const signupUrl = `${this.webBaseUrl}/auth/signup?role=${roleParam}`;
    return {
      to,
      subject: 'Your Ateva beta invite is ready',
      text:
        `Your email has been invited to the Ateva private beta.\n\n` +
        `Open ${signupUrl} to create your account using Google sign-in, or select "Create your account" under "Have an invite?" to enter your email and password for a 24-hour verification link.`,
      ttlMs: 72 * 60 * 60 * 1000,
      html: this.layout(
        'Your Ateva invite is ready',
        `<p>Your email address has been invited to the Ateva private beta.</p>` +
          `<p>You can create your account right away with Google sign-in, or open <strong>Have an invite? Create your account</strong> to register with your email and password (we will email a 24-hour confirmation link).</p>`,
        signupUrl,
        'Create your account',
        'This invitation applies only to the email address that joined the waitlist.',
      ),
    };
  }

  // ── Private ──

  private async sendViaResend(msg: EmailMessage): Promise<EmailSendResult> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(this.providerTimeoutMs),
      headers: {
        Authorization: `Bearer ${this.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [msg.to],
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
      }),
    });

    if (!res.ok) {
      // Provider bodies may echo addresses/content. Keep only the status and a
      // safe request id for correlation; never copy the raw body into logs.
      const requestId = res.headers.get('x-request-id') ?? res.headers.get('request-id') ?? 'none';
      // 4xx means the provider understood and refused: an unverified sender
      // domain, a revoked key, a rejected recipient. Retrying sends the same
      // request and gets the same answer. 408 and 429 are the exceptions —
      // both explicitly invite a retry. Everything 5xx is the provider's own
      // problem and worth retrying.
      const permanent =
        res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      this.logger.error(
        `Resend API error status=${res.status} requestId=${requestId} ` +
          `(${permanent ? 'permanent — not retrying; check EMAIL_FROM domain verification and the API key' : 'transient — will retry'})`,
      );
      return { delivered: false, driver: 'resend', permanent };
    }
    return { delivered: true, driver: 'resend' };
  }

  /** Minimal, client-safe HTML layout shared by all transactional emails.
   *
   * `title` and `footer` are HTML-escaped here — most call sites pass
   * controlled string literals for these, but the gate here is the single-source
   * safety net. Dynamic values that go into `bodyHtml` MUST be escaped by each
   * builder BEFORE interpolating into the HTML string (see
   * `buildPayoutAccountFrozenAlert` for the pattern). `ctaLabel` is always a
   * fixed literal.
   *
   * `ctaUrl` used to be interpolated raw, on the stated grounds that every
   * builder constructs it as `${webBaseUrl}/...?token=${encodeURIComponent(t)}`.
   * That was true — both call sites were checked — but it was an invariant
   * enforced only by this comment, on the emails that carry password-reset and
   * email-verification tokens. A third builder passing a user-influenced URL
   * would have injected into an `href` (`javascript:`) or broken out of the
   * attribute, and nothing would have failed. `assertSafeCtaUrl` makes the
   * invariant executable instead: the URL must parse, must be http(s), and must
   * sit on the configured web origin.
   */
  /**
   * Enforce what the layout doc claims about `ctaUrl`.
   *
   * Throws rather than sanitising: a CTA link that is not on our own origin is
   * a programming error in a builder, not user input to be cleaned up, and a
   * transactional email is the wrong place to guess at intent. Failing here
   * surfaces it at the call site; silently rewriting would hide it.
   */
  private assertSafeCtaUrl(ctaUrl: string): string {
    let parsed: URL;
    try {
      parsed = new URL(ctaUrl);
    } catch {
      throw new Error(`Email CTA URL is not a valid absolute URL: ${ctaUrl}`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      // Blocks `javascript:` and `data:` in an href.
      throw new Error(`Email CTA URL must be http(s), got ${parsed.protocol}`);
    }
    const base = new URL(this.webBaseUrl);
    if (parsed.origin !== base.origin) {
      throw new Error(
        `Email CTA URL must be on the configured web origin (${base.origin}), got ${parsed.origin}`,
      );
    }
    return ctaUrl;
  }

  private layout(
    title: string,
    bodyHtml: string,
    ctaUrl: string | null,
    ctaLabel: string | null,
    footer: string,
  ): string {
    const escapedTitle = htmlEscape(title);
    const escapedFooter = htmlEscape(footer);
    const escapedCtaLabel = ctaLabel ? htmlEscape(ctaLabel) : null;

    // Escaped as well as validated. `&` -> `&amp;` is the correct encoding for a
    // URL inside an HTML attribute and browsers decode it, so the link still
    // works; the second occurrence below is a TEXT node, where an unescaped
    // `<` would inject markup regardless of how safe the href is.
    const safeCtaUrl = ctaUrl ? htmlEscape(this.assertSafeCtaUrl(ctaUrl)) : null;

    const button =
      safeCtaUrl && escapedCtaLabel
        ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;"><tr><td style="border-radius:10px;background:#4f46e5;">
             <a href="${safeCtaUrl}" style="display:inline-block;padding:12px 28px;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;font-family:Arial,Helvetica,sans-serif;">${escapedCtaLabel}</a>
           </td></tr></table>
           <p style="font-size:12px;color:#6b7280;word-break:break-all;">Or copy this link: ${safeCtaUrl}</p>`
        : '';

    return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f8fafc;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
      <tr><td align="center">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;padding:32px;font-family:Arial,Helvetica,sans-serif;color:#111827;">
          <tr><td>
            <p style="font-weight:700;font-size:15px;margin:0 0 24px;">Ateva</p>
            <h1 style="font-size:20px;margin:0 0 12px;">${escapedTitle}</h1>
            <div style="font-size:14px;line-height:1.6;color:#374151;">${bodyHtml}</div>
            ${button}
            <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;" />
            <p style="font-size:12px;color:#9ca3af;margin:0;">${escapedFooter}</p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
  }
}
