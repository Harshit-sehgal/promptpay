import { describe, expect, it } from 'vitest';

import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard';

describe('OptionalJwtAuthGuard', () => {
  const guard = new OptionalJwtAuthGuard();

  it('passes the validated user through', () => {
    const user = { id: 'u1', role: 'advertiser' };
    expect(guard.handleRequest(null, user)).toBe(user);
  });

  it('lets a request with no or a bad token through as anonymous', () => {
    expect(guard.handleRequest(null, false)).toBeNull();
    expect(guard.handleRequest(new Error('jwt expired'), false)).toBeNull();
  });
});
