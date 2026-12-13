import * as crypto from 'crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input: string): Buffer {
  // Trim whitespace before stripping base32 `=` padding by index so trailing
  // newlines/spaces cannot leave `=` inside the decoded slice.
  const withoutWhitespace = input.toUpperCase().replace(/\s/g, '');
  let end = withoutWhitespace.length;
  while (end > 0 && withoutWhitespace.charCodeAt(end - 1) === 61 /* '=' */) end -= 1;
  const cleaned = withoutWhitespace.slice(0, end);
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error(`Invalid base32 character: ${char}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export interface TotpOptions {
  digits?: number;
  stepSeconds?: number;
  algorithm?: string;
}

export function generateTotpSecret(byteLength = 20): string {
  return base32Encode(crypto.randomBytes(byteLength));
}

export function buildOtpAuthUrl(secret: string, account: string, issuer = 'Ateva'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function hotp(secret: string, counter: number, digits: number, algorithm: string): string {
  if (!Number.isInteger(counter) || counter < 0) {
    throw new RangeError(`HOTP counter must be a non-negative integer: ${counter}`);
  }
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  // Write counter as a 64-bit big-endian unsigned integer.
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac(algorithm, key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return (code % 10 ** digits).toString().padStart(digits, '0');
}

export function generateTotp(secret: string, options: TotpOptions = {}, at = Date.now()): string {
  const digits = options.digits ?? 6;
  const step = options.stepSeconds ?? 30;
  const algorithm = options.algorithm ?? 'SHA1';
  const counter = Math.floor(at / 1000 / step);
  return hotp(secret, counter, digits, algorithm);
}

/**
 * The time step (counter) a code matched within +/- `window`, or null.
 * Callers store the last accepted step so a code cannot be replayed.
 */
export function matchTotpStep(
  secret: string,
  token: string,
  options: TotpOptions = {},
  at = Date.now(),
  window = 1,
): number | null {
  const digits = options.digits ?? 6;
  const step = options.stepSeconds ?? 30;
  const algorithm = options.algorithm ?? 'SHA1';
  const cleaned = token.replace(/\s/g, '');
  if (!/^\d+$/.test(cleaned) || cleaned.length !== digits) return null;
  const counter = Math.floor(at / 1000 / step);
  for (let i = -window; i <= window; i++) {
    if (counter + i < 0) continue;
    const expected = hotp(secret, counter + i, digits, algorithm);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(cleaned))) {
      return counter + i;
    }
  }
  return null;
}

export function verifyTotp(
  secret: string,
  token: string,
  options: TotpOptions = {},
  at = Date.now(),
  window = 1,
): boolean {
  return matchTotpStep(secret, token, options, at, window) !== null;
}
