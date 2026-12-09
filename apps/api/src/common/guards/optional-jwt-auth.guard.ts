import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Identifies the caller when a valid JWT is present but never rejects: no
 * token, or a bad one, continues as anonymous. For public routes (feedback)
 * that still want to know who a signed-in sender is.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser>(_err: unknown, user: TUser | false): TUser | null {
    return user || null;
  }
}
