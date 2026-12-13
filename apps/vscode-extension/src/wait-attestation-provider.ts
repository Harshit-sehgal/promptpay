import * as vscode from 'vscode';

import { WaitAssertionProvider } from '@ateva/shared';

/** A configured HTTPS bridge to an independently operated attester. The
 * extension sends a server-issued nonce; it never possesses signing material. */
const ATTESTATION_REQUEST_TIMEOUT_MS = 10_000;

function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return bare === 'localhost' || bare === '127.0.0.1' || bare === '::1';
}

export function createVsCodeWaitAssertionProvider(): WaitAssertionProvider | null {
  const config = vscode.workspace.getConfiguration('ateva');
  const provider = config.get<string>('attestationProvider')?.trim();
  const url = config.get<string>('attestationProviderUrl')?.trim();
  if (!provider || !url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Ateva attestation provider URL must be a valid HTTPS or loopback URL');
  }
  if (
    parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))
  ) {
    throw new Error(
      'Ateva attestation provider URL must use HTTPS (or loopback HTTP for local development)',
    );
  }
  const token =
    config.get<string>('attestationProviderToken')?.trim() ||
    process.env.ATEVA_ATTESTATION_PROVIDER_TOKEN?.trim() ||
    undefined;
  return {
    provider,
    async obtainAssertion(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ATTESTATION_REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(parsed.toString(), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ ...input, provider }),
          signal: controller.signal,
        });
        if (!response.ok)
          throw new Error(`Wait attestation provider rejected the operation (${response.status})`);
        const responseBody = (await response.json()) as { assertion?: unknown };
        if (typeof responseBody.assertion !== 'string' || responseBody.assertion.length < 32) {
          throw new Error('Wait attestation provider returned no usable assertion');
        }
        return responseBody.assertion;
      } catch (error) {
        if (controller.signal.aborted) {
          throw new Error(
            `Wait attestation provider timed out after ${ATTESTATION_REQUEST_TIMEOUT_MS}ms`,
          );
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
