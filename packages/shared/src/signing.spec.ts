import { describe, expect, it } from 'vitest';

import { canonicalJson, signPayload, verifySignature } from './signing';

describe('signing & HMAC verification', () => {
  const secret = 'test-device-secret-32-chars-minimum';

  it('produces identical canonical JSON regardless of nested key order', () => {
    const a = { outer: { b: 2, a: 1 }, z: 'last', a: 'first' };
    const b = { a: 'first', z: 'last', outer: { a: 1, b: 2 } };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(signPayload(a, secret)).toBe(signPayload(b, secret));
  });

  it('verifies a valid 64-char hex HMAC signature', () => {
    const payload = { waitStateId: 'ws-1', count: 2 };
    const sig = signPayload(payload, secret);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySignature(payload, secret, sig)).toBe(true);
    expect(verifySignature(payload, secret, sig.toUpperCase())).toBe(true);
  });

  it('rejects non-hex trailing garbage, wrong length, and non-string signatures', () => {
    const payload = { waitStateId: 'ws-1' };
    const sig = signPayload(payload, secret);

    expect(verifySignature(payload, secret, `${sig}zz`)).toBe(false);
    expect(verifySignature(payload, secret, `${sig.slice(0, 62)}zz`)).toBe(false);
    expect(verifySignature(payload, secret, sig.slice(0, 62))).toBe(false);
    expect(verifySignature(payload, secret, '')).toBe(false);
    expect(verifySignature(payload, secret, null as unknown as string)).toBe(false);
  });

  it('handles Date / toJSON values and __proto__ keys cleanly without prototype mutation', () => {
    const occurredAt = new Date('2026-12-01T12:00:00.000Z');
    const a = { occurredAt, b: 1 };
    const b = { b: 1, occurredAt };
    expect(canonicalJson(a)).toBe('{"b":1,"occurredAt":"2026-12-01T12:00:00.000Z"}');
    expect(canonicalJson(b)).toBe(canonicalJson(a));

    const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as Record<
      string,
      unknown
    >;
    expect(canonicalJson(protoPayload)).toBe('{"__proto__":{"polluted":true},"a":1}');
  });
});
