import type { AgentLifecycleEventV1 } from '@ateva/agent-protocol';

/**
 * Resolve the environment kind stamped on outgoing agent lifecycle events.
 * Uses explicit `ATEVA_ENVIRONMENT_KIND` when set, infers `'development'` when
 * `ATEVA_API_URL` points at loopback, and defaults to `'production'` (matching
 * the packaged CLI's default API origin).
 */
export function resolveAgentEnvironmentKind(
  env: NodeJS.ProcessEnv = process.env,
): AgentLifecycleEventV1['environmentKind'] {
  const candidate = env.ATEVA_ENVIRONMENT_KIND;
  if (
    candidate === 'development' ||
    candidate === 'test' ||
    candidate === 'sandbox' ||
    candidate === 'staging' ||
    candidate === 'production'
  ) {
    return candidate;
  }
  const apiUrl = env.ATEVA_API_URL;
  if (apiUrl) {
    try {
      const host = new URL(apiUrl).hostname;
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '[::1]' ||
        host.endsWith('.localhost')
      ) {
        return 'development';
      }
    } catch {
      // Invalid URL overrides do not downgrade to development.
    }
  }
  return 'production';
}
