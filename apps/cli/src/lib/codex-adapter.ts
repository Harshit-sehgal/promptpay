import { normalizeToolFamily } from './claude-code-adapter';

export const CODEX_ADAPTER_VERSION = 'codex-0.1.0';

/**
 * Codex lifecycle hooks Ateva subscribes to. Checked 2026-12-07 against
 * developers.openai.com/codex/hooks: user hooks live in `$CODEX_HOME/hooks.json`
 * (default `~/.codex/hooks.json`, see `resolveCodexHooksPath`), use the same
 * `{ hooks: { Event: [{ matcher?, hooks: [{ type: 'command', command,
 * timeout }] }] } }` shape as Claude Code, and get JSON on stdin. Every event
 * carries `session_id`; turn events carry `turn_id`; tool events carry
 * `tool_name` and `tool_use_id`.
 *
 * The command must stay observational: exit 0 with no stdout. Exit 2 blocks
 * the agent, and stdout is injected as model context on some events and
 * rejected as invalid on Stop.
 */
export const CODEX_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'Interrupt',
  'SessionEnd',
] as const;

export type CodexHookEvent = (typeof CODEX_HOOK_EVENTS)[number];

/**
 * Seconds Codex waits for each hook. SessionEnd and Interrupt run while Codex
 * is closing or aborting, so Codex caps them at 3s (default 1s); the rest get
 * a short budget so a stuck Ateva can never hold a turn.
 */
export function codexHookTimeoutSeconds(event: string): number {
  return event === 'SessionEnd' || event === 'Interrupt' ? 3 : 10;
}

export type CodexTrustStatus = 'user_trust_required';

export type CodexCapabilityStatus = {
  provider: 'codex_cli';
  adapterVersion: string;
  supported: true;
  trustStatus: CodexTrustStatus;
  reason: string;
  configPath?: string;
};

export type CodexAdapterResult = {
  providerEvent: CodexHookEvent;
  input: Record<string, unknown>;
  adapterVersion: string;
};

export const CODEX_TRUST_NOTE =
  'Codex runs these hooks only after you trust them: open Codex and run /hooks';

const EVENT_SET = new Set<string>(CODEX_HOOK_EVENTS);
const TOOL_EVENTS = new Set<string>(['PreToolUse', 'PostToolUse', 'PermissionRequest']);

export function getCodexCapabilityStatus(configPath?: string): CodexCapabilityStatus {
  return {
    provider: 'codex_cli',
    adapterVersion: CODEX_ADAPTER_VERSION,
    supported: true,
    trustStatus: 'user_trust_required',
    reason: CODEX_TRUST_NOTE,
    ...(configPath ? { configPath } : {}),
  };
}

/**
 * Project a Codex hook payload onto the small generic input hook-ingestion
 * understands. The raw payload is never returned: Codex sends the prompt,
 * tool input, transcript path, cwd and the last assistant message, and none
 * of them are needed to time a wait.
 */
export function adaptCodexHook(
  providerEvent: string,
  input: unknown,
  now: Date = new Date(),
): CodexAdapterResult | null {
  if (!EVENT_SET.has(providerEvent)) return null;
  if (!isRecord(input)) return null;

  const event = providerEvent as CodexHookEvent;
  const projected: Record<string, unknown> = {};

  copyString(input, projected, 'session_id', ['session_id']);
  copyString(input, projected, 'turn_id', ['turn_id']);
  copyString(input, projected, 'task_id', ['agent_id', 'subagent_id']);

  if (TOOL_EVENTS.has(event)) {
    // Several tools run in one turn, so turn_id alone would hash them alike
    // and drop all but the first as replays. tool_use_id is unique per call;
    // the event type in the replay material keeps Pre and Post apart.
    const toolUseId = readString(input, ['tool_use_id']);
    if (toolUseId) projected.event_id = toolUseId;
    else projected.timestamp = wholeSecond(now);
    const toolFamily = codexToolFamily(readString(input, ['tool_name']));
    if (toolFamily) projected.toolFamily = toolFamily;
  }

  if (event === 'PostToolUse') projected.success = readBoolean(input, ['success']) ?? true;
  const permissionMode = readString(input, ['permission_mode']);
  if (permissionMode && permissionMode.length <= 64) projected.permission_mode = permissionMode;

  return { providerEvent: event, input: projected, adapterVersion: CODEX_ADAPTER_VERSION };
}

export function isCodexHookEvent(value: string): value is CodexHookEvent {
  return EVENT_SET.has(value);
}

/** Codex tool names map to the same coarse families as Claude's. */
export function codexToolFamily(
  toolName: string | undefined,
): ReturnType<typeof normalizeToolFamily> {
  if (!toolName) return undefined;
  const normalized = toolName.trim().toLowerCase();
  if (['exec_command', 'local_shell', 'unified_exec', 'write_stdin'].includes(normalized)) {
    return 'shell';
  }
  if (normalized === 'apply_patch') return 'editor';
  if (normalized === 'web_search') return 'network';
  return normalizeToolFamily(toolName);
}

function wholeSecond(now: Date): string {
  return new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
}

function copyString(
  input: Record<string, unknown>,
  output: Record<string, unknown>,
  target: string,
  keys: string[],
): void {
  const value = readString(input, keys);
  if (value) output[target] = value;
}

function readString(input: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim() && value.length <= 512) return value.trim();
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const key of keys) {
    if (typeof input[key] === 'boolean') return input[key];
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
