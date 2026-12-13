import * as bcrypt from 'bcryptjs';
import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { Prisma } from '@ateva/db';
import { DEFAULT_COMPANY_NAME, UserRole } from '@ateva/shared';

import { AuditService } from '../audit/audit.service';
import { isActiveAccountStatus } from '../common/utils/account-status';
import { privacyPseudonym } from '../common/utils/privacy-hash';
import { PrismaService } from '../config/prisma.service';
import type { SignupInviteIntent } from '../email/email.service';
import { audienceIncludes, SignupInvitePayload, TokenPayload } from './auth.constants';
import { AuthEmailTrait } from './auth-email.trait';
import { AuthSessionTrait } from './auth-session.trait';
import { AuthTotpTrait } from './auth-totp.trait';
import { GoogleOAuthDto, LoginDto, SignUpDto } from './dto';
import { normalizeAuthEmail } from './email-normalization';
import {
  INVITE_EMAIL_SENT_CODE,
  INVITE_TOKEN_INVALID_CODE,
  type SignupGateService,
} from './signup-gate.service';
import { GoogleTokenVerifier } from './strategies/google-token-verifier';

// Cost-matched dummy hash for unknown/social-only/inactive accounts. Performing
// exactly one bcrypt comparison on every password-login path prevents account
// existence and account-type timing oracles.
const DUMMY_PASSWORD_HASH = '$2b$12$yM0nJf2yL6WOrYktKZzAruQ79UYryiVNYm7ldEcj53Z/l2mVxLzyS';

export class AuthCoreTrait {
  declare prisma: PrismaService;
  declare jwt: JwtService;
  declare config: ConfigService;
  declare googleVerifier: GoogleTokenVerifier;
  declare audit: AuditService;
  declare signupGate: SignupGateService;
  declare jwtSecret: string;
  declare publicKey: string;

  /** ── Sign Up ── */
  async signUp(dto: SignUpDto) {
    const email = normalizeAuthEmail(dto.email);
    // Waitlist-only beta: refuse account creation before any other check, so a
    // closed gate answers identically for known and unknown emails (no
    // existence oracle beyond what invited people can already see).
    const admission = await this.signupGate.assertCanCreateAccount(email);
    // A-034: every self-service account creation must prove the user accepted
    // the required age/terms/privacy consent. Refuse creation otherwise so the
    // acceptance is auditable per user and policy version.
    if (!dto.ageConfirmed || !dto.termsAccepted) {
      throw new BadRequestException(
        'You must confirm you are 18+ and accept the Terms and Privacy Policy to sign up',
      );
    }
    const signupConsentVersions = this.resolveSignupConsentVersions(dto.policyVersion);
    // Optimistic pre-check: catch sequential duplicate signups with a cheap
    // read before paying the bcrypt.hash cost on a doomed insert. Concurrent
    // signups race past this check; the P2002 catch below translates the
    // unique-constraint failure into the same ConflictException so the
    // loser always sees a clean 409 instead of a 500.
    const existing = await this.findUserByAuthEmail(email);
    if (existing) throw new ConflictException('Email already registered');
    // Waitlist beta: an invite belongs to an inbox, and a password signup alone
    // proves nothing about owning it. Until the signup carries the signed link
    // we mailed to that inbox, mail the link instead of creating the account,
    // so knowing an invited address is not enough to claim the invite.
    const inboxProven = dto.inviteToken
      ? await this.verifySignupInvite(dto.inviteToken, email, admission === 'invited')
      : false;
    if (admission === 'invited' && !inboxProven) {
      return this.mailSignupInvite(email, { role: dto.role, referrerCode: dto.referrerCode });
    }
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const { user } = await this.withReferralCodeRetry((referralCode) =>
      this.prisma.$transaction(async (tx) => {
        let createdUser;
        try {
          createdUser = await tx.user.create({
            data: {
              email,
              passwordHash,
              name: dto.name,
              role: dto.role,
              country: dto.country,
              referralCode,
              ...(inboxProven ? { emailVerified: true } : {}),
            },
          });
        } catch (err: unknown) {
          if (isUniqueViolationOn(err, 'email')) {
            throw new ConflictException('Email already registered');
          }
          throw err;
        }
        // Developer onboarding: create settings + trust score
        if (dto.role === UserRole.DEVELOPER) {
          await tx.userSettings.create({ data: { userId: createdUser.id } });
          await tx.trustScore.create({ data: { userId: createdUser.id } });
        }
        // Advertiser onboarding: create advertiser profile stub
        if (dto.role === UserRole.ADVERTISER) {
          await tx.advertiser.create({
            data: {
              userId: createdUser.id,
              companyName: dto.name || DEFAULT_COMPANY_NAME,
              billingEmail: email,
            },
          });
        }
        // Handle referral if provided
        if (dto.referrerCode) {
          const normalizedReferrerCode = dto.referrerCode.trim().toUpperCase();
          const referrer = await tx.user.findUnique({
            where: { referralCode: normalizedReferrerCode },
          });
          if (referrer) {
            await tx.referral.create({
              data: {
                referrerId: referrer.id,
                referredId: createdUser.id,
                code: `ref_${createdUser.id.slice(0, 8)}_${Date.now()}`,
              },
            });
          }
        }
        const consentRows = await this.createSignupConsentRecords(
          tx,
          createdUser,
          'signup',
          signupConsentVersions,
        );
        await this.audit.logStrict(
          {
            actorId: createdUser.id,
            actorRole: createdUser.role,
            action: 'signup',
            targetType: 'user',
            targetId: createdUser.id,
            afterSnap: { role: createdUser.role },
          },
          tx,
        );
        await this.logSignupConsents(createdUser, consentRows, 'signup', tx);
        return { user: createdUser, consentRows };
      }),
    );
    if (inboxProven) await this.signupGate.markOnboarded(email);
    const tokens = await this.generateTokenPair(user.id, user.role);
    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  /**
   * Mail an invited inbox the signed link that finishes its signup. No account
   * is created here. In dev/test the token is also returned (like email
   * verification) so automated suites can follow the link.
   */
  private async mailSignupInvite(email: string, intent: SignupInviteIntent) {
    const token = await this.jwt.signAsync(
      {
        email,
        action: 'signup-invite',
        iss: this.config.get<string>('JWT_ISSUER', 'ateva'),
        aud: 'signup-invite',
      },
      { algorithm: 'RS256', expiresIn: '24h', ...this.primaryKeyIdOption() },
    );
    const result = await this.email.sendSignupInvite(email, token, intent);
    if (!result.delivered) {
      throw new ServiceUnavailableException(
        'We could not email your invite link right now. Please try again shortly.',
      );
    }
    const nodeEnv = this.config.get<string>('NODE_ENV');
    const expose = nodeEnv === 'development' || nodeEnv === 'test';
    return {
      inviteEmailSent: true as const,
      code: INVITE_EMAIL_SENT_CODE,
      message: 'Check your inbox: we emailed you a link to finish creating your account.',
      ...(expose ? { inviteToken: token } : {}),
    };
  }

  /**
   * Whether `token` is a live invite link for exactly this email. With
   * `strict`, a bad token is an error the client can act on (ask for a fresh
   * link); otherwise it is ignored and the signup proceeds unverified.
   */
  private async verifySignupInvite(token: string, email: string, strict: boolean) {
    try {
      const payload = await this.verifyAuthJwt<SignupInvitePayload>(token, {
        issuer: this.config.get<string>('JWT_ISSUER', 'ateva'),
        audience: 'signup-invite',
      });
      if (payload.action === 'signup-invite' && payload.email === email) return true;
    } catch {
      // fall through
    }
    if (!strict) return false;
    throw new BadRequestException({
      statusCode: 400,
      code: INVITE_TOKEN_INVALID_CODE,
      message:
        'This invite link is invalid, expired, or for a different email. Sign up again with your invited email to get a fresh link.',
    });
  }

  /** ── Login ── */
  async login(dto: LoginDto) {
    const email = normalizeAuthEmail(dto.email);
    const user = await this.findUserByAuthEmail(email);
    const valid = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !valid || !user.passwordHash || !isActiveAccountStatus(user.status)) {
      // Audit: login attempt for unknown email
      await this.audit.logStrict({
        actorId: 'anonymous',
        actorRole: 'anonymous',
        action: 'login_failed',
        targetType: 'user',
        targetId: user?.id ?? privacyPseudonym(email, 'login-target'),
        afterSnap: { reason: 'invalid_credentials' },
      });
      throw new UnauthorizedException('Invalid credentials');
    }
    await this.assertTwoFactorSatisfied(user, dto.twoFactorToken, dto.twoFactorBackupCode);
    await this.audit.logStrict({
      actorId: user.id,
      actorRole: user.role,
      action: 'login_success',
      targetType: 'user',
      targetId: user.id,
    });
    const tokens = await this.generateTokenPair(
      user.id,
      user.role,
      undefined,
      user.twoFactorEnabled ? Math.floor(Date.now() / 1000) : undefined,
    );
    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  /** ── Google OAuth ──
   *  Verifies the Google ID token, then:
   *  1. Finds user by googleId → login
   *  2. Finds user by email → link Google account, then login
   *  3. No user → create new account with Google profile info
   */
  async googleOAuth(dto: GoogleOAuthDto) {
    const payload = await this.googleVerifier.verify(dto.idToken);
    if (!payload.email_verified) {
      throw new UnauthorizedException('Google account email is not verified');
    }
    const googleId = payload.sub;
    const email = normalizeAuthEmail(payload.email);
    const name = payload.name || undefined;
    const role = dto.role || UserRole.DEVELOPER;
    // 1. Find by googleId
    let user = await this.prisma.user.findUnique({ where: { googleId } });
    if (user) {
      // Existing Google user — just login
      if (!isActiveAccountStatus(user.status)) {
        throw new UnauthorizedException('Invalid credentials');
      }
      await this.assertTwoFactorSatisfied(user, dto.twoFactorToken, dto.twoFactorBackupCode);
      const tokens = await this.generateTokenPair(
        user.id,
        user.role,
        undefined,
        user.twoFactorEnabled ? Math.floor(Date.now() / 1000) : undefined,
      );
      return { user: this.sanitizeUser(user), ...tokens };
    }
    // 2. Find by email — REFUSE silent email-link to prevent account takeover.
    //    If an attacker registers a Google account with a victim's email and
    //    presents its ID token, linking by email alone would silently grant
    //    them tokens for the victim's pre-existing password account. The
    //    user must explicitly link Google from inside the existing account
    //    (see /auth/link/google) after proving ownership via password or a
    //    fresh signed email-link request.
    const existingByEmail = await this.findUserByAuthEmail(email);
    if (existingByEmail) {
      // Audit the attempted takeover so the real owner can detect it.
      await this.audit.logStrict({
        actorId: 'anonymous',
        actorRole: 'anonymous',
        action: 'google_link_blocked_existing_email',
        targetType: 'user',
        targetId: existingByEmail.id,
        afterSnap: { reason: 'existing_email_requires_explicit_link' },
      });
      throw new ConflictException(
        'An account with this email already exists. Sign in with your password and link Google from your account settings.',
      );
    }
    // 3. Create new user + companion records atomically. Mirror the
    // transactional `signUp` path so a failure mid-onboarding cannot leave an
    // orphaned user without its settings / trust score / advertiser profile.
    // A-034: a brand-new Google account is still a self-service signup, so the
    // client must have collected age/terms consent first. Existing Google
    // users (matched by googleId above) keep their original acceptance.
    // Waitlist-only beta: only this new-account branch is gated, so existing
    // Google users above still sign in.
    await this.signupGate.assertCanCreateAccount(email);
    if (!dto.ageConfirmed || !dto.termsAccepted) {
      throw new BadRequestException(
        'You must confirm you are 18+ and accept the Terms and Privacy Policy to sign up',
      );
    }
    const signupConsentVersions = this.resolveSignupConsentVersions(dto.policyVersion);
    const googleSignup = await this.withReferralCodeRetry((referralCode) =>
      this.prisma.$transaction(async (tx) => {
        let createdUser;
        try {
          createdUser = await tx.user.create({
            data: {
              email,
              googleId,
              name,
              role,
              googleVerified: true,
              emailVerified: true,
              referralCode,
            },
          });
        } catch (err: unknown) {
          if (isUniqueViolationOn(err, 'email') || isUniqueViolationOn(err, 'google')) {
            throw new ConflictException('Account already exists');
          }
          throw err;
        }
        // Developer onboarding: create settings + trust score
        if (role === UserRole.DEVELOPER) {
          await tx.userSettings.create({ data: { userId: createdUser.id } });
          await tx.trustScore.create({ data: { userId: createdUser.id } });
        }
        // Advertiser onboarding: create advertiser profile stub
        if (role === UserRole.ADVERTISER) {
          await tx.advertiser.create({
            data: {
              userId: createdUser.id,
              companyName: name || DEFAULT_COMPANY_NAME,
              billingEmail: email,
            },
          });
        }
        // Handle referral if provided
        if (dto.referrerCode) {
          const normalizedReferrerCode = dto.referrerCode.trim().toUpperCase();
          const referrer = await tx.user.findUnique({
            where: { referralCode: normalizedReferrerCode },
          });
          if (referrer && referrer.id !== createdUser.id) {
            await tx.referral.create({
              data: {
                referrerId: referrer.id,
                referredId: createdUser.id,
                code: `ref_${createdUser.id.slice(0, 8)}_${Date.now()}`,
              },
            });
          }
        }
        const consentRows = await this.createSignupConsentRecords(
          tx,
          createdUser,
          'google_signup',
          signupConsentVersions,
        );
        await this.audit.logStrict(
          {
            actorId: createdUser.id,
            actorRole: createdUser.role,
            action: 'google_signup',
            targetType: 'user',
            targetId: createdUser.id,
            afterSnap: { role: createdUser.role, googleVerified: true },
          },
          tx,
        );
        await this.logSignupConsents(createdUser, consentRows, 'google_signup', tx);
        return { user: createdUser, consentRows };
      }),
    );
    user = googleSignup.user;
    await this.signupGate.markOnboarded(email);
    const tokens = await this.generateTokenPair(user.id, user.role);
    return { user: this.sanitizeUser(user), ...tokens };
  }

  /** ── Refresh Token Rotation ──
   *  Implements rotation + reuse detection:
   *  - Only refresh tokens may be exchanged for a new pair.
   *  - If a refresh token is used twice, the entire token family is revoked.
   *  - This prevents token replay attacks and blocks short-lived stolen access
   *    tokens from minting long-lived refresh tokens.
   */
  async refresh(token: string) {
    let payload: TokenPayload;
    try {
      payload = await this.verifyAuthJwt<TokenPayload>(token, {
        issuer: this.config.get<string>('JWT_ISSUER', 'ateva'),
        audience: this.config.get<string>('JWT_AUDIENCE', 'ateva-client'),
      });
    } catch {
      throw new UnauthorizedException('Invalid token');
    }

    if (!audienceIncludes(payload.aud, 'refresh') || !payload.jti) {
      throw new UnauthorizedException('Invalid refresh token payload');
    }
    const jti = payload.jti;
    // Serialize all rotations/reuse handling in a token family. The advisory
    // transaction lock closes the race where a replay revokes a family before
    // the winning request has inserted its child session.
    const familyLock = payload.family ?? jti;
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${familyLock}, 0))`;
      const revokeResult = await tx.session.updateMany({
        where: { id: jti, userId: payload.sub, revoked: false },
        data: { revoked: true },
      });
      if (revokeResult.count === 0) {
        const racedSession = await tx.session.findUnique({
          where: { id: jti },
          select: { tokenFamily: true },
        });
        // When the session row still exists, revoke the entire family it
        // belongs to — the CAS-lose signals token reuse and the DB-truth
        // family is the server's view of which devices are siblings.
        //
        // When the session row is gone (cleanup cron prunes it after
        // expiresAt + 7d), there is no DB-truth family to revoke. The
        // `payload.family` claim is self-asserted by the JWT bearer and
        // must NOT be trusted as a revocation target. Just reject.
        if (racedSession) {
          await tx.session.updateMany({
            where: {
              userId: payload.sub,
              ...(racedSession.tokenFamily ? { tokenFamily: racedSession.tokenFamily } : {}),
            },
            data: { revoked: true },
          });
        }
        await this.audit.logStrict(
          {
            actorId: payload.sub,
            actorRole: 'unknown',
            action: 'refresh_reuse_detected',
            targetType: 'session',
            targetId: jti,
            afterSnap: {
              reason: 'cas_lost',
              sessionRowGone: !racedSession,
              family: racedSession?.tokenFamily ?? null,
            },
          },
          tx,
        );
        return { error: 'reuse' as const };
      }

      const session = await tx.session.findUnique({ where: { id: jti } });
      if (!session) return { error: 'invalid' as const };
      if (!(await this.verifyRefreshTokenHash(token, session.tokenHash))) {
        await tx.session.updateMany({
          where: {
            userId: payload.sub,
            ...(session.tokenFamily ? { tokenFamily: session.tokenFamily } : {}),
          },
          data: { revoked: true },
        });
        await this.audit.logStrict(
          {
            actorId: payload.sub,
            actorRole: 'unknown',
            action: 'refresh_reuse_detected',
            targetType: 'session',
            targetId: jti,
            afterSnap: { reason: 'hash_mismatch', family: session.tokenFamily },
          },
          tx,
        );
        return { error: 'hash' as const };
      }
      const user = await tx.user.findUnique({ where: { id: payload.sub } });
      if (!user || !isActiveAccountStatus(user.status)) return { error: 'inactive' as const };
      const tokens = await this.generateTokenPair(
        user.id,
        user.role,
        session.tokenFamily || undefined,
        payload.mfaAt,
        tx,
      );
      return { tokens };
    });
    if ('tokens' in outcome) return outcome.tokens;
    if (outcome.error === 'reuse') {
      throw new UnauthorizedException(
        'Token reuse detected. Every session in this sign-in was revoked.',
      );
    }
    if (outcome.error === 'hash') {
      throw new UnauthorizedException(
        'Token hash mismatch. Every session in this sign-in was revoked.',
      );
    }
    throw new UnauthorizedException('Invalid refresh session');
  }

  /** ── Logout ── */
  async logout(userId: string, jti?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({
        where: { userId, ...(jti ? { id: jti } : {}) },
        data: { revoked: true },
      });
      await this.audit.logStrict(
        {
          actorId: userId,
          actorRole: user?.role ?? 'unknown',
          action: 'logout',
          targetType: 'session',
          targetId: jti ?? userId,
        },
        tx,
      );
    });
    return { loggedOut: true };
  }

  /** ── Get Current User ── */
  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        trustLevel: true,
        country: true,
        emailVerified: true,
        passwordHash: true,
        googleVerified: true,
        githubVerified: true,
        // Surface the TOTP enrollment flag so clients (web settings +
        // payouts 2FA gate, CLI/VSCode trust display) see the real value.
        // Previously this column was omitted from the `select`, so `/auth/me`
        // never carried it — the shared `MeResponse` contract, which DOES
        // list `twoFactorEnabled`, drifted silently and the web UI's
        // "verified" badge fell back to `false` even for enrolled users.
        twoFactorEnabled: true,
        referralCode: true,
        createdAt: true,
      },
    });
    if (!user) throw new UnauthorizedException();
    const { passwordHash: _passwordHash, ...safeUser } = user;
    return { ...safeUser, hasPassword: Boolean(_passwordHash) };
  }

  /**
   * Run `create` with a fresh referral code, retrying on a referral-code
   * collision. Each attempt must be its own transaction: Postgres aborts a
   * transaction after a failed statement, so retrying inside it cannot work.
   */
  private async withReferralCodeRetry<T>(create: (referralCode: string) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        return await create(await this.generateReferralCode());
      } catch (err: unknown) {
        if (!isUniqueViolationOn(err, 'referral')) throw err;
      }
    }
    throw new ConflictException('Could not allocate a unique referral code');
  }

  getGoogleClientId() {
    return this.config.get<string>('GOOGLE_CLIENT_ID', '');
  }

  async findUserByAuthEmail(email: string) {
    const canonical = normalizeAuthEmail(email);
    const exact = await this.prisma.user.findUnique({ where: { email: canonical } });
    if (exact) return exact;
    // Transitional compatibility until the canonicalization migration has
    // normalized legacy mixed-case rows.
    return this.prisma.user.findFirst({
      where: { email: { equals: canonical, mode: 'insensitive' } },
    });
  }
}
export interface AuthCoreTrait extends AuthTotpTrait, AuthSessionTrait, AuthEmailTrait {}

function isUniqueViolationOn(err: unknown, field: string): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === 'P2002' &&
    uniqueViolationIncludes(err, field)
  );
}

/**
 * Whether a P2002 names `field`. Prisma reports the violated columns in
 * `meta.target` with the classic engine, but with the pg driver adapter
 * (Prisma 7) `meta.target` is absent and the columns live under
 * `meta.driverAdapterError.cause.constraint.fields`. Reading only `target`
 * turned every concurrent duplicate signup into a 500 instead of a 409.
 */
export function uniqueViolationIncludes(
  error: Prisma.PrismaClientKnownRequestError,
  field: string,
): boolean {
  const meta = (error.meta ?? {}) as {
    target?: unknown;
    driverAdapterError?: {
      cause?: { constraint?: { fields?: unknown; index?: unknown }; originalMessage?: unknown };
    };
  };
  const cause = meta.driverAdapterError?.cause;
  const evidence = [meta.target, cause?.constraint?.fields, cause?.constraint?.index];
  return JSON.stringify(evidence).toLowerCase().includes(field.toLowerCase());
}
