import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const REQUIRE_ADMIN_MFA_KEY = 'require_admin_mfa';

/** Mark a read endpoint (e.g. bulk PII export) as requiring recent admin MFA proof in production. */
export const RequireAdminMfa = () => SetMetadata(REQUIRE_ADMIN_MFA_KEY, true);

interface AdminStepUpRequest {
  method?: string;
  user?: {
    role?: string;
    twoFactorEnabled?: boolean;
    mfaAt?: number;
  };
}

/** Require recent TOTP proof for privileged state changes in production. */
@Injectable()
export class AdminMfaStepUpGuard implements CanActivate {
  private readonly production: boolean;
  private readonly maxAgeSeconds: number;

  constructor(config: ConfigService) {
    this.production = config.get<string>('NODE_ENV') === 'production';
    this.maxAgeSeconds = config.get<number>('ADMIN_MFA_STEP_UP_MAX_AGE_SECONDS', 600);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AdminStepUpRequest>();
    if (!this.production) {
      return true;
    }
    const handler = typeof context.getHandler === 'function' ? context.getHandler() : undefined;
    const cls = typeof context.getClass === 'function' ? context.getClass() : undefined;
    const forceMfa = Boolean(
      (handler && Reflect.getMetadata(REQUIRE_ADMIN_MFA_KEY, handler)) ||
      (cls && Reflect.getMetadata(REQUIRE_ADMIN_MFA_KEY, cls)),
    );
    if (!forceMfa && !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '')) {
      return true;
    }
    if (!req.user || !['admin', 'super_admin', 'support'].includes(req.user.role ?? '')) {
      return true;
    }
    const mfaAt = req.user.mfaAt;
    const age = mfaAt ? Math.floor(Date.now() / 1000) - mfaAt : Number.POSITIVE_INFINITY;
    if (!req.user.twoFactorEnabled || age < 0 || age > this.maxAgeSeconds) {
      throw new ForbiddenException(
        'Recent two-factor authentication is required for this admin action',
      );
    }
    return true;
  }
}
