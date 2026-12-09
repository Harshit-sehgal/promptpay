import { describe, expect, it } from 'vitest';

import {
  InviteEmailSentError,
  inviteTokenEmail,
  isInviteEmailSent,
  isInviteTokenInvalid,
  readInviteTokenFromLocation,
} from './signup-invite';

const b64url = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');

describe('signup invite helpers', () => {
  it('reads the email from an invite token payload, for display only', () => {
    expect(inviteTokenEmail(`${b64url({})}.${b64url({ email: 'a@b.co' })}.sig`)).toBe('a@b.co');
  });

  it('decodes a non-ASCII email as UTF-8', () => {
    expect(inviteTokenEmail(`x.${b64url({ email: 'josé@exämple.co' })}.y`)).toBe('josé@exämple.co');
  });

  it.each([
    ['no payload', 'abc'],
    ['bad base64/json', 'a.@@@.c'],
    ['no email claim', `x.${b64url({ sub: 'u' })}.y`],
    ['a non-string email', `x.${b64url({ email: 42 })}.y`],
    ['an oversized email', `x.${b64url({ email: `${'a'.repeat(260)}@b.co` })}.y`],
  ])('returns no email for %s', (_label, token) => {
    expect(inviteTokenEmail(token)).toBe('');
  });

  it('reads ?invite= and refuses absurd lengths', () => {
    expect(readInviteTokenFromLocation('?invite=abc&role=developer')).toBe('abc');
    expect(readInviteTokenFromLocation('?role=developer')).toBe('');
    expect(readInviteTokenFromLocation(`?invite=${'a'.repeat(5000)}`)).toBe('');
  });

  it('recognises the mailed-link outcome and the invalid-link refusal', () => {
    expect(isInviteEmailSent(new InviteEmailSentError('x'))).toBe(true);
    expect(isInviteEmailSent({ code: 'INVITE_EMAIL_SENT' })).toBe(true);
    expect(isInviteEmailSent(new Error('x'))).toBe(false);
    expect(isInviteEmailSent(null)).toBe(false);
    expect(
      isInviteTokenInvalid({ response: { status: 400, data: { code: 'INVITE_TOKEN_INVALID' } } }),
    ).toBe(true);
    expect(
      isInviteTokenInvalid({ response: { status: 403, data: { code: 'INVITE_TOKEN_INVALID' } } }),
    ).toBe(false);
    expect(isInviteTokenInvalid({ response: { status: 400, data: {} } })).toBe(false);
  });
});
