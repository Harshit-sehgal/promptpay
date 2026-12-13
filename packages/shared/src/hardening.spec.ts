import { describe, expect, it, vi } from 'vitest';

import { getNumber } from './feature-flags';
import { passwordValidationError } from './password-policy';
import { generateTotp, matchTotpStep, verifyTotp } from './totp';
import { WaitAttestationFlow } from './wait-attestation';

describe('WaitAttestationFlow concurrency and validation', () => {
  it('deduplicates concurrent begin() calls for the same waitStateId', async () => {
    let resolveSession!: (val: {
      attestationSessionId: string;
      nonce: string;
      operationStartDeadline: string;
      consumeDeadline: string;
    }) => void;
    const createWaitAttestationSession = vi.fn(
      () =>
        new Promise<{
          attestationSessionId: string;
          nonce: string;
          operationStartDeadline: string;
          consumeDeadline: string;
        }>((resolve) => {
          resolveSession = resolve;
        }),
    );
    const consumeWaitAttestation = vi.fn().mockResolvedValue({});
    const flow = new WaitAttestationFlow({ createWaitAttestationSession, consumeWaitAttestation });
    const provider = { provider: 'stub', obtainAssertion: vi.fn().mockResolvedValue('jwt') };

    const p1 = flow.begin({ deviceId: 'd1', sessionId: 's1', waitStateId: 'w1', provider });
    const p2 = flow.begin({ deviceId: 'd1', sessionId: 's1', waitStateId: 'w1', provider });
    expect(createWaitAttestationSession).toHaveBeenCalledTimes(1);

    resolveSession({
      attestationSessionId: 'att-1',
      nonce: 'n-1',
      operationStartDeadline: '2099-01-01T00:00:00.000Z',
      consumeDeadline: '2099-01-01T00:10:00.000Z',
    });
    await Promise.all([p1, p2]);
    await flow.consume('w1');
    expect(consumeWaitAttestation).toHaveBeenCalledTimes(1);
  });

  it('prevents cancel() during in-flight begin() from leaving a pending session', async () => {
    let resolveSession!: (val: {
      attestationSessionId: string;
      nonce: string;
      operationStartDeadline: string;
      consumeDeadline: string;
    }) => void;
    const flow = new WaitAttestationFlow({
      createWaitAttestationSession: () =>
        new Promise((resolve) => {
          resolveSession = resolve;
        }),
      consumeWaitAttestation: vi.fn(),
    });
    const provider = { provider: 'stub', obtainAssertion: vi.fn().mockResolvedValue('jwt') };

    const beginPromise = flow.begin({
      deviceId: 'd1',
      sessionId: 's1',
      waitStateId: 'w-cancel',
      provider,
    });
    flow.cancel('w-cancel');
    resolveSession({
      attestationSessionId: 'att-c',
      nonce: 'n-c',
      operationStartDeadline: '2099-01-01T00:00:00.000Z',
      consumeDeadline: '2099-01-01T00:10:00.000Z',
    });
    await beginPromise;
    await expect(flow.consume('w-cancel')).rejects.toThrow(/No pending wait attestation/);
  });

  it('rejects concurrent consume() and malformed consumeDeadline values', async () => {
    const flow = new WaitAttestationFlow({
      createWaitAttestationSession: vi.fn().mockResolvedValue({
        attestationSessionId: 'att-2',
        nonce: 'n-2',
        operationStartDeadline: '2099-01-01T00:00:00.000Z',
        consumeDeadline: '2099-01-01T00:10:00.000Z',
      }),
      consumeWaitAttestation: vi.fn().mockResolvedValue({}),
    });
    let releaseAssertion!: (val: string) => void;
    const provider = {
      provider: 'stub',
      obtainAssertion: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            releaseAssertion = resolve;
          }),
      ),
    };
    await flow.begin({ deviceId: 'd1', sessionId: 's1', waitStateId: 'w2', provider });
    const c1 = flow.consume('w2');
    const c2 = flow.consume('w2');
    await expect(c2).rejects.toThrow(/No pending wait attestation/);
    releaseAssertion('assertion-token');
    await c1;

    const badDeadlineFlow = new WaitAttestationFlow({
      createWaitAttestationSession: vi.fn().mockResolvedValue({
        attestationSessionId: 'att-bad',
        nonce: 'n-bad',
        operationStartDeadline: 'not-a-date',
        consumeDeadline: 'not-a-date',
      }),
      consumeWaitAttestation: vi.fn(),
    });
    await badDeadlineFlow.begin({
      deviceId: 'd1',
      sessionId: 's1',
      waitStateId: 'w-bad',
      provider,
    });
    await expect(badDeadlineFlow.consume('w-bad')).rejects.toThrow(/expired/i);
  });
});

describe('totp, feature-flags, and password-policy edge cases', () => {
  it('decodes base32 secrets with trailing whitespace after padding and guards step < 0', () => {
    const secret = 'JBSWY3DPEHPK3PXP== \n';
    const token = generateTotp(secret, {}, 60_000);
    expect(verifyTotp(secret, token, {}, 60_000)).toBe(true);
    expect(matchTotpStep(secret, generateTotp(secret, {}, 0), {}, 0, 1)).toBe(0);
  });

  it('rejects whitespace and Infinity in getNumber', () => {
    process.env.FEATURE_TEST_BLANK = '   ';
    process.env.FEATURE_TEST_INF = 'Infinity';
    try {
      expect(getNumber('TEST_BLANK', 42)).toBe(42);
      expect(getNumber('TEST_INF', 42)).toBe(42);
    } finally {
      delete process.env.FEATURE_TEST_BLANK;
      delete process.env.FEATURE_TEST_INF;
    }
  });

  it('rejects common complexity-satisfying passwords', () => {
    expect(passwordValidationError('Password1!')).toBe('Choose a less common password');
  });
});
