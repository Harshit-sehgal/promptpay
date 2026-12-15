import { createHash } from 'crypto';
import * as http from 'node:http';
import { describe, expect, it, vi } from 'vitest';

const getOrCreateInstallationIdMock = vi.hoisted(() => vi.fn());
const getDeviceEventSecretMock = vi.hoisted(() => vi.fn());

vi.mock('./credentials', async () => {
  const actual = await vi.importActual<typeof import('./credentials')>('./credentials');
  return {
    ...actual,
    getOrCreateInstallationId: getOrCreateInstallationIdMock,
    getDeviceEventSecret: getDeviceEventSecretMock,
  };
});

import { ApiClient, resolveApiBaseUrl, waitlistUrl } from './api-client';
import { Credentials } from './credentials';
import { createCliWaitAssertionProvider } from './wait-attestation-provider';

const creds: Credentials = {
  email: 'dev@example.com',
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  userId: 'user_123',
  role: 'developer',
};

function raw(client: ApiClient, url: string) {
  return (
    client as unknown as {
      raw<T>(method: 'GET' | 'POST' | 'PATCH', path: string): Promise<T>;
    }
  ).raw('GET', url);
}

function stubRaw(client: ApiClient, response: unknown) {
  const request = vi.fn().mockResolvedValue(response);
  (client as unknown as { raw: typeof request }).raw = request;
  return request;
}

describe('ApiClient transport policy', () => {
  it('uses a random installation identity for a fresh device registration', async () => {
    getOrCreateInstallationIdMock.mockResolvedValueOnce('d7c4d9c5-4b73-4f98-9f33-54d6f8f0132b');
    const client = new ApiClient({ ...creds });
    const request = stubRaw(client, { id: 'device-1', eventSecret: 'event-secret-1' });

    await expect(client.getOrRegisterDevice()).resolves.toBe('device-1');

    expect(request).toHaveBeenCalledWith(
      'POST',
      '/extension/register-device',
      expect.objectContaining({
        fingerprintHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        installationId: 'd7c4d9c5-4b73-4f98-9f33-54d6f8f0132b',
      }),
    );
    const payload = request.mock.calls[0]?.[2] as { fingerprintHash: string };
    const expectedFingerprint = createHash('sha256')
      .update('ateva-installation:d7c4d9c5-4b73-4f98-9f33-54d6f8f0132b')
      .digest('hex');
    expect(payload.fingerprintHash).toBe(expectedFingerprint);
  });

  it('retries without installationId when an older strict API rejects it', async () => {
    getOrCreateInstallationIdMock.mockResolvedValueOnce('d7c4d9c5-4b73-4f98-9f33-54d6f8f0132b');
    const client = new ApiClient({ ...creds });
    const request = vi
      .fn()
      .mockRejectedValueOnce({
        status: 400,
        message: ['property installationId should not exist'],
      })
      .mockResolvedValueOnce({ id: 'device-1', eventSecret: 'event-secret-1' });
    (client as unknown as { raw: typeof request }).raw = request;

    await expect(client.getOrRegisterDevice()).resolves.toBe('device-1');

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[2]).not.toHaveProperty('installationId');
  });

  it('keeps the random identity for a migrated installation that lost its secret', async () => {
    getOrCreateInstallationIdMock.mockResolvedValueOnce('d7c4d9c5-4b73-4f98-9f33-54d6f8f0132b');
    getDeviceEventSecretMock.mockResolvedValueOnce(null);
    const client = new ApiClient({
      ...creds,
      deviceUUID: 'migrated-device',
      installationId: 'd7c4d9c5-4b73-4f98-9f33-54d6f8f0132b',
    });
    const request = stubRaw(client, { id: 'migrated-device', eventSecret: 'event-secret-1' });

    await expect(client.getOrRegisterDevice()).resolves.toBe('migrated-device');

    expect(request.mock.calls[0]?.[2]).toHaveProperty(
      'installationId',
      'd7c4d9c5-4b73-4f98-9f33-54d6f8f0132b',
    );
  });

  it('omits the new installation identity for legacy recovery registration', async () => {
    getOrCreateInstallationIdMock.mockResolvedValueOnce('d7c4d9c5-4b73-4f98-9f33-54d6f8f0132b');
    getDeviceEventSecretMock.mockResolvedValueOnce(null);
    const client = new ApiClient({ ...creds, deviceUUID: 'legacy-device' });
    const request = stubRaw(client, { id: 'legacy-device', eventSecret: 'event-secret-1' });

    await expect(client.getOrRegisterDevice()).resolves.toBe('legacy-device');

    expect(request.mock.calls[0]?.[2]).not.toHaveProperty('installationId');
  });

  it('sends the agent protocol version header for lifecycle batches', async () => {
    const server = http.createServer((request, response) => {
      expect(request.headers['x-ateva-agent-protocol-version']).toBe('1');
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind');
    try {
      const rawRequest = (
        new ApiClient(creds) as unknown as {
          raw<T>(
            method: 'GET' | 'POST' | 'PATCH',
            path: string,
            body?: Record<string, unknown>,
          ): Promise<T>;
        }
      ).raw;
      await expect(
        rawRequest.call(
          new ApiClient(creds),
          'POST',
          `http://127.0.0.1:${address.port}/api/v1/agent-events/batch`,
          {},
        ),
      ).resolves.toEqual({});
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('refuses cleartext requests to non-loopback hosts', async () => {
    await expect(raw(new ApiClient(creds), 'http://example.com/api/v1/auth/me')).rejects.toThrow(
      /refuses to send credentials/,
    );
  });

  it('refuses non-HTTP protocols even for loopback hosts', async () => {
    await expect(raw(new ApiClient(creds), 'ftp://localhost/api/v1/auth/me')).rejects.toThrow(
      /refuses to send credentials/,
    );
  });
});

describe('resolveApiBaseUrl (A-013)', () => {
  const base = { ATEVA_API_URL: undefined, NODE_ENV: undefined };

  it('defaults to the production origin for a packaged install', () => {
    expect(resolveApiBaseUrl({ ...base })).toBe('https://ateva.vercel.app/api/v1');
  });

  it('honours an explicit ATEVA_API_URL override (local dev)', () => {
    expect(resolveApiBaseUrl({ ...base, ATEVA_API_URL: 'http://localhost:4002/api/v1' })).toBe(
      'http://localhost:4002/api/v1',
    );
  });

  it('uses the production origin when NODE_ENV=production', () => {
    expect(resolveApiBaseUrl({ ...base, NODE_ENV: 'production' })).toBe(
      'https://ateva.vercel.app/api/v1',
    );
  });

  it('prefers ATEVA_API_URL even when NODE_ENV=production', () => {
    expect(
      resolveApiBaseUrl({
        ...base,
        NODE_ENV: 'production',
        ATEVA_API_URL: 'http://localhost:4002/api/v1',
      }),
    ).toBe('http://localhost:4002/api/v1');
  });
});

describe('ApiClient currency totals', () => {
  it('preserves and parses ledger balance currency maps', async () => {
    const client = new ApiClient(creds);
    const request = stubRaw(client, {
      available: { amountMinor: '2500', currency: 'USD', byCurrency: { USD: '2500', EUR: '125' } },
      pending: { amountMinor: '900', currency: 'EUR', byCurrency: { USD: '50', EUR: '900' } },
      total: { amountMinor: '4000', currency: 'EUR', byCurrency: { USD: '1000', EUR: '4000' } },
      paidOut: { amountMinor: '1500', currency: 'USD', byCurrency: { USD: '1500', EUR: '300' } },
    });

    const result = await client.getBalance();

    expect(request).toHaveBeenCalledWith('GET', '/ledger/balance', undefined);
    expect(result.available.byCurrency).toEqual({ USD: 2500n, EUR: 125n });
    expect(result.pending.byCurrency).toEqual({ USD: 50n, EUR: 900n });
    expect(result.total.byCurrency).toEqual({ USD: 1000n, EUR: 4000n });
    expect(result.paidOut.byCurrency).toEqual({ USD: 1500n, EUR: 300n });
  });

  it('preserves ledger amounts above Number.MAX_SAFE_INTEGER', async () => {
    const client = new ApiClient(creds);
    stubRaw(client, {
      available: {
        amountMinor: '9007199254740993',
        currency: 'USD',
        byCurrency: { USD: '9007199254740993' },
      },
      pending: { amountMinor: '0', currency: 'USD', byCurrency: { USD: '0' } },
      total: {
        amountMinor: '9007199254740993',
        currency: 'USD',
        byCurrency: { USD: '9007199254740993' },
      },
      paidOut: { amountMinor: '0', currency: 'USD', byCurrency: { USD: '0' } },
    });

    const result = await client.getBalance();

    expect(result.available.amountMinor).toBe(9_007_199_254_740_993n);
    expect(result.available.byCurrency?.USD).toBe(9_007_199_254_740_993n);
  });

  it('preserves and parses developer dashboard currency maps', async () => {
    const client = new ApiClient(creds);
    const request = stubRaw(client, {
      estimatedEarnings: '425',
      confirmedEarnings: '125',
      pendingEarnings: '900',
      heldEarnings: '75',
      availableForPayoutMinor: '125',
      recoveryDebtMinor: '0',
      lifetimeEarnings: '4000',
      estimatedEarningsByCurrency: { USD: '6000', EUR: '425' },
      confirmedEarningsByCurrency: { USD: '2500', EUR: '125' },
      pendingEarningsByCurrency: { USD: '50', EUR: '900' },
      heldEarningsByCurrency: { USD: '25', EUR: '75' },
      availableForPayoutByCurrency: { USD: '2500', EUR: '125' },
      lifetimeEarningsByCurrency: { USD: '1000', EUR: '4000' },
      trustLevel: 'normal',
      trustScore: 72,
    });

    const result = await client.getOverview();

    expect(request).toHaveBeenCalledWith('GET', '/developer/dashboard', undefined);
    expect(result.estimatedEarningsByCurrency).toEqual({ USD: 6000n, EUR: 425n });
    expect(result.confirmedEarningsByCurrency).toEqual({ USD: 2500n, EUR: 125n });
    expect(result.pendingEarningsByCurrency).toEqual({ USD: 50n, EUR: 900n });
    expect(result.heldEarningsByCurrency).toEqual({ USD: 25n, EUR: 75n });
    expect(result.availableForPayoutByCurrency).toEqual({ USD: 2500n, EUR: 125n });
    expect(result.lifetimeEarningsByCurrency).toEqual({ USD: 1000n, EUR: 4000n });
  });
});

describe('signup mode and waitlist link', () => {
  it.each([
    [{ signupMode: 'open' }, 'open'],
    [{ signupMode: 'waitlist' }, 'waitlist'],
    [{ signupMode: 'OPEN' }, 'waitlist'],
    [{}, 'waitlist'],
    [null, 'waitlist'],
  ])('reads %j as %s', async (config, mode) => {
    const client = new ApiClient(null);
    const request = stubRaw(client, config);
    await expect(client.getSignupMode()).resolves.toBe(mode);
    expect(request).toHaveBeenCalledWith('GET', '/auth/config');
  });

  it('reads a failed config request as waitlist, never as open', async () => {
    const client = new ApiClient(null);
    (client as unknown as { raw: () => Promise<never> }).raw = () =>
      Promise.reject(Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }));
    await expect(client.getSignupMode()).resolves.toBe('waitlist');
  });

  it('builds the waitlist link from the API origin', () => {
    expect(waitlistUrl('https://ateva.vercel.app/api/v1')).toBe(
      'https://ateva.vercel.app/#waitlist',
    );
  });

  it('points a local API at the local web app, not the API port', () => {
    expect(waitlistUrl('http://localhost:4002/api/v1', {})).toBe('http://localhost:3000/#waitlist');
    expect(
      waitlistUrl('http://127.0.0.1:4002/api/v1', { WEB_BASE_URL: 'http://localhost:3100' }),
    ).toBe('http://localhost:3100/#waitlist');
  });

  it('falls back to the production waitlist for an unparseable API URL', () => {
    expect(waitlistUrl('not a url')).toBe('https://ateva.vercel.app/#waitlist');
  });

  it('retries non-JSON 502 responses via attached status property', async () => {
    let calls = 0;
    const server = http.createServer((_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(502, { 'Content-Type': 'text/html' });
        response.end('<html>Bad Gateway</html>');
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind');
    try {
      const client = new ApiClient(creds);
      const rawRequest = (
        client as unknown as {
          raw<T>(method: 'GET' | 'POST' | 'PATCH', path: string): Promise<T>;
        }
      ).raw;
      await expect(
        rawRequest.call(client, 'GET', `http://127.0.0.1:${address.port}/api/v1/health`),
      ).resolves.toEqual({ ok: true });
      expect(calls).toBe(2);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('enforces HTTPS on non-loopback wait-attestation providers regardless of NODE_ENV', () => {
    expect(() =>
      createCliWaitAssertionProvider({
        ATEVA_ATTESTATION_PROVIDER: 'stub',
        ATEVA_ATTESTATION_PROVIDER_URL: 'http://attest.example.com/attest',
      }),
    ).toThrow(/https:\/\//);

    expect(
      createCliWaitAssertionProvider({
        ATEVA_ATTESTATION_PROVIDER: 'stub',
        ATEVA_ATTESTATION_PROVIDER_URL: 'http://127.0.0.1:4003/attest',
      }),
    ).not.toBeNull();
  });
});
