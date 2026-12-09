/**
 * Waitlist beta: an invited email/password signup is answered with a link
 * mailed to that inbox (202 `INVITE_EMAIL_SENT`), and the account is created
 * only when the signup comes back with that link's token. This keeps someone
 * who merely knows an invited address from claiming the invite.
 */

export const INVITE_EMAIL_SENT_CODE = 'INVITE_EMAIL_SENT';
export const INVITE_TOKEN_INVALID_CODE = 'INVITE_TOKEN_INVALID';

/** Thrown by `signup()` when the API mailed a link instead of creating the account. */
export class InviteEmailSentError extends Error {
  readonly code = INVITE_EMAIL_SENT_CODE;

  constructor(message: string) {
    super(message);
    this.name = 'InviteEmailSentError';
  }
}

export function isInviteEmailSent(error: unknown): error is InviteEmailSentError {
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === INVITE_EMAIL_SENT_CODE
  );
}

/** True for the API's 400 refusing a bad, expired or mismatched invite link. */
export function isInviteTokenInvalid(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const response = (error as { response?: { status?: unknown; data?: { code?: unknown } } })
    .response;
  return response?.status === 400 && response.data?.code === INVITE_TOKEN_INVALID_CODE;
}

/**
 * The email an invite link was minted for, to prefill the form. Display only:
 * the token is not verified here, the API verifies it and refuses a mismatch.
 */
export function inviteTokenEmail(token: string): string {
  try {
    const part = token.split('.')[1];
    if (!part) return '';
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    // atob yields bytes; the payload is UTF-8, so decode it for non-ASCII addresses.
    const text = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    const json = JSON.parse(text);
    return typeof json?.email === 'string' && json.email.length <= 254 ? json.email : '';
  } catch {
    return '';
  }
}

/** Read `?invite=` once from the current URL; empty when absent or too long. */
export function readInviteTokenFromLocation(search: string): string {
  const token = new URLSearchParams(search).get('invite') ?? '';
  return token.length > 0 && token.length <= 4096 ? token : '';
}
