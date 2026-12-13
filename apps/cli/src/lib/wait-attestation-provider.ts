import { WaitAssertionProvider } from '@ateva/shared';

function isLoopbackHost(hostname: string): boolean {
  const host =
    hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1).toLowerCase()
      : hostname.toLowerCase();
  return (
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
  );
}

/**
 * Adapter for a separately operated independent-proof service. The CLI never
 * manufactures an assertion: it hands the nonce to the configured provider
 * over HTTPS (or loopback HTTP for local testing) and accepts only that
 * provider's signed response.
 */
export function createCliWaitAssertionProvider(
  env: NodeJS.ProcessEnv = process.env,
): WaitAssertionProvider | null {
  const provider = env.ATEVA_ATTESTATION_PROVIDER?.trim();
  const url = env.ATEVA_ATTESTATION_PROVIDER_URL?.trim();
  const authToken = env.ATEVA_ATTESTATION_PROVIDER_TOKEN?.trim();
  if (!provider || !url) return null;
  // Validate the URL up front so a typo'd or non-HTTPS remote provider config
  // fails fast even when NODE_ENV is unset (e.g. globally-installed CLI).
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`ATEVA_ATTESTATION_PROVIDER_URL is not a valid URL: "${url}"`);
  }
  const allowedHttpLoopback = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (parsed.protocol !== 'https:' && !allowedHttpLoopback) {
    throw new Error(
      'ATEVA_ATTESTATION_PROVIDER_URL must use https:// (or http://localhost for local development)',
    );
  }
  // A hung attestation provider must not hang the wait loop forever; 10s
  // covers a cold TLS handshake plus signing round-trip with room to spare.
  const timeoutMs = 10_000;
  return {
    provider,
    async obtainAssertion(input) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(parsed.toString(), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
          },
          body: JSON.stringify({ ...input, provider }),
          signal: controller.signal,
        });
        if (!response.ok)
          throw new Error(`Attestation provider rejected the wait (${response.status})`);
        const body = (await response.json()) as { assertion?: unknown };
        if (typeof body.assertion !== 'string' || body.assertion.length < 32) {
          throw new Error('Attestation provider returned no usable assertion');
        }
        return body.assertion;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new Error(`Attestation provider timed out after ${timeoutMs}ms`);
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
