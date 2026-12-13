import { AgentProvider } from '@ateva/agent-protocol';

import { sendAgentEventToBridge } from '../lib/agent-bridge';
import { adaptClaudeCodeHook } from '../lib/claude-code-adapter';
import { adaptCodexHook } from '../lib/codex-adapter';
import { getCredentials, getDeviceEventSecret } from '../lib/credentials';
import { HookConfigManager } from '../lib/hook-config';
import { maxHookInputBytes, normalizeHookEvent, readHookInputJson } from '../lib/hook-ingestion';

export type HookIngestOptions = {
  provider?: string;
  event?: string;
  input?: string;
};

const PROVIDERS = new Set<AgentProvider>([
  'claude_code',
  'codex_cli',
  'aider',
  'generic_wrapper',
  'vscode',
  'unknown',
]);

/**
 * Ingest one provider hook without making a network request. Hook failures are
 * intentionally non-blocking: provider commands must continue even when
 * Ateva is not installed, logged in, or locally available.
 */
export async function runHookIngest(options: HookIngestOptions): Promise<boolean> {
  const provider = options.provider?.trim() as AgentProvider | undefined;
  const providerEvent = options.event?.trim();
  if (!provider || !PROVIDERS.has(provider) || !providerEvent) return false;

  const raw = options.input ?? (await readStdin());
  const input = readHookInputJson(raw);
  if (!input) return false;

  try {
    const credentials = await getCredentials();
    const deviceId = credentials?.deviceUUID;
    if (!credentials?.installationId || !deviceId) return false;
    const integrationProvider =
      provider === 'claude_code' ? 'claude-code' : provider === 'codex_cli' ? 'codex' : null;
    if (integrationProvider && new HookConfigManager().isDisabled(integrationProvider))
      return false;
    const adapted =
      provider === 'claude_code'
        ? adaptClaudeCodeHook(providerEvent, input)
        : provider === 'codex_cli'
          ? adaptCodexHook(providerEvent, input)
          : null;
    if (integrationProvider && !adapted) return false;
    const event = normalizeHookEvent({
      provider,
      providerEvent: adapted?.providerEvent ?? providerEvent,
      input: adapted?.input ?? input,
      installationId: credentials.installationId,
      deviceId,
      identifierSecret: await getDeviceEventSecret(),
      ...(adapted?.adapterVersion ? { adapterVersion: adapted.adapterVersion } : {}),
      environmentId: process.env.ATEVA_ENVIRONMENT_ID ?? 'local',
    });
    if (!event) return false;

    await sendAgentEventToBridge({
      installationId: credentials.installationId,
      deviceId,
      event,
    });
    return true;
  } catch {
    // Never print provider payloads or block the provider hook on local
    // credential, keychain, socket, or spool failures.
    return false;
  }
}

const STDIN_READ_TIMEOUT_MS = 1_500;

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (value: string, abortStream = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (abortStream) {
        process.stdin.pause();
        process.stdin.destroy?.();
      }
      resolve(value);
    };
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      bytes += buf.byteLength;
      if (bytes > maxHookInputBytes()) {
        finish('', true);
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      finish(Buffer.concat(chunks).toString('utf8'));
    };
    const onError = () => {
      finish('', true);
    };
    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onError);
    };
    const timer = setTimeout(() => finish('', true), STDIN_READ_TIMEOUT_MS);
    timer.unref?.();
    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onError);
    process.stdin.resume();
  });
}
