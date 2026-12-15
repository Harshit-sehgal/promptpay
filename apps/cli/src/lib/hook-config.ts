import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { getAtevaDataDirectory } from './agent-spool';
import { CODEX_HOOK_EVENTS, CODEX_TRUST_NOTE, codexHookTimeoutSeconds } from './codex-adapter';

export const HOOK_CONFIG_VERSION = 1;
export const ATEVA_HOOK_MARKER = 'ateva-managed-hook-v1';

export type IntegrationProvider = 'claude-code' | 'codex';

/** Both providers use the same `{ hooks: { Event: [groups] } }` JSON shape. */
export const VERIFIED_INTEGRATION_PROVIDERS: IntegrationProvider[] = ['claude-code', 'codex'];
type ConfigShape = Record<string, unknown>;

type HookCommand = {
  type: 'command';
  command: string;
  /** Seconds; Codex only. Claude Code keeps its own default. */
  timeout?: number;
};

type HookGroup = {
  matcher?: string;
  hooks: HookCommand[];
  [key: string]: unknown;
};

export type IntegrationStatus = 'not_installed' | 'active' | 'degraded' | 'disabled' | 'managed';

/** User-facing capability tier for integration health and fallback decisions. */
export type IntegrationCapability = 'native' | 'wrapper' | 'degraded' | 'disabled';

export type IntegrationStatusResult = {
  provider: IntegrationProvider;
  status: IntegrationStatus;
  capability: IntegrationCapability;
  configPath: string;
  installed: boolean;
  ownedEntries: number;
  expectedEvents: string[];
  missingEvents: string[];
  backupCount: number;
  reason?: string;
  /** A step the user still has to take outside Ateva, such as trusting the hooks. */
  note?: string;
  backupPath?: string;
};

export type IntegrationChangeResult = IntegrationStatusResult & {
  changed: boolean;
  backupPath?: string;
};

/** An install that was computed but not written, plus the diff it would make. */
export type IntegrationPlanResult = IntegrationChangeResult & {
  /** Unified-style diff lines (`+`/`-`/` `), empty when nothing would change. */
  diff: string[];
};

export type HookConfigManagerOptions = {
  homeDir?: string;
  configPaths?: Partial<Record<IntegrationProvider, string>>;
  stateDir?: string;
  executable?: string;
  now?: () => Date;
  /** Environment used to resolve `CODEX_HOME`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
};

/**
 * Codex reads user hooks from `$CODEX_HOME/hooks.json`, falling back to
 * `~/.codex/hooks.json` (developers.openai.com/codex/hooks, checked
 * 2026-12-07). Hooks never lived in `~/.codex/config.json`; `config.toml` may
 * hold an inline `[hooks]` table instead, which this manager does not edit.
 */
export function resolveCodexHooksPath(homeDir: string, env: NodeJS.ProcessEnv): string {
  const codexHome = env.CODEX_HOME?.trim();
  return path.join(
    codexHome ? path.resolve(codexHome) : path.join(homeDir, '.codex'),
    'hooks.json',
  );
}

const PROVIDER_CONFIG: Record<
  IntegrationProvider,
  { relativePath: string; events: string[]; protocolProvider: string }
> = {
  'claude-code': {
    relativePath: path.join('.claude', 'settings.json'),
    events: [
      'SessionStart',
      'UserPromptSubmit',
      'PreToolUse',
      'PermissionRequest',
      'PostToolUse',
      'PostToolUseFailure',
      'SubagentStart',
      'SubagentStop',
      'TaskCreated',
      'TaskCompleted',
      'Stop',
      'StopFailure',
      'SessionEnd',
    ],
    protocolProvider: 'claude_code',
  },
  codex: {
    relativePath: path.join('.codex', 'hooks.json'),
    events: [...CODEX_HOOK_EVENTS],
    protocolProvider: 'codex_cli',
  },
};

/**
 * Manage only the Ateva-owned command entries in provider JSON settings.
 * Provider-specific event normalization remains in hook-ingestion/adapters;
 * this module deliberately treats the provider config as an opaque JSON tree
 * except for its top-level `hooks` object.
 */
export class HookConfigManager {
  private readonly homeDir: string;
  private readonly stateDir: string;
  private readonly executable: string;
  private readonly now: () => Date;
  private readonly configPaths: Record<IntegrationProvider, string>;

  constructor(options: HookConfigManagerOptions = {}) {
    this.homeDir = options.homeDir ?? os.homedir();
    this.stateDir =
      options.stateDir ?? getAtevaDataDirectory(options.env ?? process.env, this.homeDir);
    this.executable = options.executable ?? resolveExecutable();
    this.now = options.now ?? (() => new Date());
    this.configPaths = {
      'claude-code':
        options.configPaths?.['claude-code'] ??
        path.join(this.homeDir, PROVIDER_CONFIG['claude-code'].relativePath),
      codex:
        options.configPaths?.codex ??
        resolveCodexHooksPath(this.homeDir, options.env ?? process.env),
    };
  }

  /**
   * Decide what an install would do, without doing any of it.
   *
   * Split out so `install()` and `plan()` cannot disagree. A dry-run that
   * re-implements the real path's branching is worse than no dry-run at all:
   * it drifts silently and then reassures the operator about a write that never
   * happens that way. Both callers evaluate exactly this decision; only the
   * application of it differs.
   */
  private resolveInstall(provider: IntegrationProvider):
    | { kind: 'invalid'; reason: string }
    | {
        kind: 'apply';
        current: ConfigShape;
        raw: string | undefined;
        next: ConfigShape;
        changed: boolean;
      } {
    const current = this.readConfig(provider);
    if (current.kind === 'invalid') return { kind: 'invalid', reason: current.reason };
    if (current.kind === 'missing') {
      // A missing config is safe to create, but still uses the same atomic path
      // and protected permissions as an existing provider file.
      return {
        kind: 'apply',
        current: {},
        raw: undefined,
        next: mergeOwnedHooks({}, provider, this.executable),
        changed: true,
      };
    }

    if (hasManagedLock(current.config)) {
      return {
        kind: 'invalid',
        reason: 'provider configuration is managed or locked; edit it manually',
      };
    }

    const unsupportedShape = findUnsupportedHookShape(current.config, provider);
    if (unsupportedShape) return { kind: 'invalid', reason: unsupportedShape };
    const next = mergeOwnedHooks(current.config, provider, this.executable);
    return {
      kind: 'apply',
      current: current.config,
      raw: current.raw,
      next,
      changed: JSON.stringify(current.config) !== JSON.stringify(next),
    };
  }

  install(provider: IntegrationProvider): IntegrationChangeResult {
    const decision = this.resolveInstall(provider);
    if (decision.kind === 'invalid') return this.invalidResult(provider, decision.reason);

    const backupPath = decision.changed
      ? this.writeConfig(provider, decision.next, decision.raw)
      : undefined;
    this.persistState(provider, decision.next);
    return this.result(provider, decision.next, decision.changed, backupPath);
  }

  /**
   * Report exactly what `install()` would write to the provider config, and
   * write nothing.
   *
   * This closes the "show diff before install where feasible" requirement. It
   * matters more than a normal preview because the file being edited is the
   * operator's live coding-agent configuration on their own machine: the
   * cheapest moment to notice that Ateva is about to touch something
   * unexpected is before the first install, not from a backup afterwards.
   */
  plan(provider: IntegrationProvider): IntegrationPlanResult {
    const decision = this.resolveInstall(provider);
    if (decision.kind === 'invalid') {
      return { ...this.invalidResult(provider, decision.reason), diff: [] };
    }

    // Reported from the PROSPECTIVE config, so the operator sees the state the
    // install would produce without comparing on-disk configHash against the new tree.
    return {
      ...this.result(provider, decision.next, decision.changed, undefined, {
        skipDriftCheck: true,
      }),
      diff: diffJsonLines(decision.current, decision.next),
    };
  }

  repair(provider: IntegrationProvider): IntegrationChangeResult {
    return this.install(provider);
  }

  setDisabled(provider: IntegrationProvider, disabled: boolean): IntegrationStatusResult {
    const current = this.readConfig(provider);
    if (current.kind === 'invalid') return this.invalidResult(provider, current.reason);
    const config = current.kind === 'valid' ? current.config : {};
    this.persistState(provider, config, disabled);
    return this.status(provider);
  }

  uninstall(provider: IntegrationProvider): IntegrationChangeResult {
    const current = this.readConfig(provider);
    if (current.kind === 'invalid') return this.invalidResult(provider, current.reason);
    if (current.kind === 'missing') return this.result(provider, {}, false);
    if (hasManagedLock(current.config)) {
      return this.invalidResult(
        provider,
        'provider configuration is managed or locked; edit it manually',
      );
    }

    const unsupportedShape = findUnsupportedHookShape(current.config, provider);
    if (unsupportedShape) return this.invalidResult(provider, unsupportedShape);
    const next = removeOwnedHooks(current.config, provider);
    const changed = JSON.stringify(current.config) !== JSON.stringify(next);
    const backupPath = changed ? this.writeConfig(provider, next, current.raw) : undefined;
    if (changed || ownedCommands(next, provider).size === 0) {
      this.clearState(provider);
    }
    return this.result(provider, next, changed, backupPath);
  }

  status(provider: IntegrationProvider): IntegrationStatusResult {
    const current = this.readConfig(provider);
    if (current.kind === 'invalid') return this.invalidResult(provider, current.reason);
    if (current.kind === 'missing') return this.result(provider, {}, false);
    if (hasManagedLock(current.config)) {
      return this.invalidResult(
        provider,
        'provider configuration is managed or locked; edit it manually',
      );
    }
    const unsupportedShape = findUnsupportedHookShape(current.config, provider);
    if (unsupportedShape) return this.invalidResult(provider, unsupportedShape);
    return this.result(provider, current.config, false);
  }

  getConfigPath(provider: IntegrationProvider): string {
    return this.configPaths[provider];
  }

  isDisabled(provider: IntegrationProvider): boolean {
    return readState(this.statePath(provider))?.disabled === true;
  }

  private result(
    provider: IntegrationProvider,
    config: ConfigShape,
    changed: boolean,
    backupPath?: string,
    options?: { skipDriftCheck?: boolean },
  ): IntegrationChangeResult {
    const definition = providerDefinition(provider);
    const owned = ownedCommands(config, provider);
    const missingEvents = definition.events.filter((event) => !owned.has(event));
    let status: IntegrationStatus = 'not_installed';
    if (owned.size > 0 && missingEvents.length === 0) status = 'active';
    else if (owned.size > 0) status = 'degraded';
    const state = readState(this.statePath(provider));
    const stateDrifted =
      !options?.skipDriftCheck &&
      Boolean(state?.configHash && state.configHash !== hashConfig(config));
    if (state?.disabled === true) status = 'disabled';
    else if (stateDrifted) status = 'degraded';
    return {
      provider,
      status,
      capability: capabilityForStatus(status),
      configPath: this.configPaths[provider],
      installed: owned.size > 0,
      ownedEntries: owned.size,
      expectedEvents: [...definition.events],
      missingEvents,
      backupCount: countBackups(this.configPaths[provider]),
      ...(stateDrifted
        ? {
            reason:
              'provider configuration was manually modified; run repair to restore Ateva entries',
          }
        : {}),
      ...(provider === 'codex' && owned.size > 0 ? { note: CODEX_TRUST_NOTE } : {}),
      changed,
      ...(backupPath ? { backupPath } : {}),
    };
  }

  private invalidResult(provider: IntegrationProvider, reason: string): IntegrationChangeResult {
    const definition = providerDefinition(provider);
    return {
      provider,
      status: reason.includes('managed') || reason.includes('locked') ? 'managed' : 'degraded',
      capability: 'degraded',
      configPath: this.configPaths[provider],
      installed: false,
      ownedEntries: 0,
      expectedEvents: [...definition.events],
      missingEvents: [...definition.events],
      backupCount: countBackups(this.configPaths[provider]),
      changed: false,
      reason,
    };
  }

  private readConfig(
    provider: IntegrationProvider,
  ):
    | { kind: 'missing' }
    | { kind: 'invalid'; reason: string }
    | { kind: 'valid'; config: ConfigShape; raw: string } {
    const file = this.configPaths[provider];
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (error: unknown) {
      if (isFileError(error, 'ENOENT')) return { kind: 'missing' };
      return { kind: 'invalid', reason: 'cannot read provider configuration' };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || Array.isArray(parsed)) {
        return { kind: 'invalid', reason: 'provider configuration must be a JSON object' };
      }
      return { kind: 'valid', config: parsed, raw };
    } catch {
      return { kind: 'invalid', reason: 'provider configuration contains invalid JSON' };
    }
  }

  private writeConfig(
    provider: IntegrationProvider,
    config: ConfigShape,
    original?: string,
  ): string | undefined {
    const file = this.configPaths[provider];
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const backupPath =
      original === undefined ? undefined : createBackup(file, original, this.now());
    const temporary = `${file}.${process.pid}.${this.now().getTime()}.tmp`;
    const serialized = `${JSON.stringify(config, null, 2)}\n`;
    try {
      fs.writeFileSync(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(temporary, 0o600);
      } catch {
        // Best effort on filesystems without POSIX permissions.
      }
      try {
        fs.renameSync(temporary, file);
      } catch (error: unknown) {
        // Never unlink a live provider configuration as a replacement
        // fallback: a process termination between unlink and rename could
        // lose the user's hooks. On platforms that cannot atomically replace
        // an existing file, fail closed; the protected backup remains
        // available and the original file is untouched.
        throw error;
      }
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // Rename success or an earlier write failure may leave no temporary file.
      }
    }
    return backupPath;
  }

  private statePath(provider: IntegrationProvider): string {
    return path.join(this.stateDir, `integration-${provider}.json`);
  }

  private persistState(provider: IntegrationProvider, config: ConfigShape, disabled = false): void {
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    const state = {
      version: HOOK_CONFIG_VERSION,
      provider,
      configPath: this.configPaths[provider],
      marker: ATEVA_HOOK_MARKER,
      configHash: hashConfig(config),
      ...(disabled ? { disabled: true } : {}),
      updatedAt: this.now().toISOString(),
    };
    const file = this.statePath(provider);
    const temporary = `${file}.${process.pid}.${this.now().getTime()}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      try {
        fs.renameSync(temporary, file);
      } catch (error: unknown) {
        if (!isFileError(error, 'EEXIST') && !isFileError(error, 'EPERM')) throw error;
        try {
          fs.unlinkSync(file);
          fs.renameSync(temporary, file);
        } catch (replacementError: unknown) {
          throw replacementError;
        }
      }
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // Best effort cleanup.
      }
    }
  }

  private clearState(provider: IntegrationProvider): void {
    try {
      fs.unlinkSync(this.statePath(provider));
    } catch {
      // State is advisory; the provider file is authoritative.
    }
  }
}

export function providerDefinition(provider: IntegrationProvider) {
  return PROVIDER_CONFIG[provider];
}

function findUnsupportedHookShape(
  config: ConfigShape,
  provider: IntegrationProvider,
): string | undefined {
  if (!isRecord(config.hooks)) return undefined;
  for (const event of providerDefinition(provider).events) {
    if (event in config.hooks && !Array.isArray(config.hooks[event])) {
      return `provider hook entry ${event} has an unsupported shape; no file was changed`;
    }
  }
  return undefined;
}

function mergeOwnedHooks(
  config: ConfigShape,
  provider: IntegrationProvider,
  executable: string,
): ConfigShape {
  const next = cloneRecord(config);
  const existingHooks = isRecord(next.hooks) ? cloneRecord(next.hooks) : {};
  const commandByEvent = new Map<string, unknown[]>();
  for (const event of providerDefinition(provider).events) {
    const existing = Array.isArray(existingHooks[event]) ? existingHooks[event] : [];
    const groups = existing.map((entry) =>
      isHookGroup(entry) ? { ...entry, hooks: [...entry.hooks] } : entry,
    );
    const command = hookCommand(provider, event, executable);
    const ownedIndex = groups.findIndex(
      (entry) =>
        isHookGroup(entry) && entry.hooks.some((hook) => isOwnedHook(hook, provider, event)),
    );
    if (ownedIndex >= 0) {
      const ownedGroup = groups[ownedIndex];
      if (isHookGroup(ownedGroup)) {
        groups[ownedIndex] = {
          ...ownedGroup,
          hooks: ownedGroup.hooks.map((hook) =>
            isOwnedHook(hook, provider, event) ? command : hook,
          ),
        };
      }
    } else {
      groups.push({ hooks: [command] });
    }
    commandByEvent.set(event, groups);
  }
  for (const [event, groups] of commandByEvent) existingHooks[event] = groups;
  next.hooks = existingHooks;
  return next;
}

function removeOwnedHooks(config: ConfigShape, provider: IntegrationProvider): ConfigShape {
  const next = cloneRecord(config);
  if (!isRecord(next.hooks)) return next;
  const hooks = cloneRecord(next.hooks);
  for (const [event, rawGroups] of Object.entries(hooks)) {
    if (!Array.isArray(rawGroups)) continue;
    const groups = rawGroups.flatMap((entry) => {
      if (!isHookGroup(entry)) return [entry];
      const remainingHooks = entry.hooks.filter((hook) => !isOwnedHook(hook, provider, event));
      return remainingHooks.length > 0 ? [{ ...entry, hooks: remainingHooks }] : [];
    });
    if (groups.length === 0) delete hooks[event];
    else hooks[event] = groups;
  }
  if (Object.keys(hooks).length === 0) delete next.hooks;
  else next.hooks = hooks;
  return next;
}

function hookCommand(
  provider: IntegrationProvider,
  event: string,
  executable: string,
): HookCommand {
  const protocolProvider = providerDefinition(provider).protocolProvider;
  const command =
    process.platform === 'win32'
      ? `${windowsQuote(executable)} hooks ingest --provider ${protocolProvider} --event ${windowsQuote(event)} && rem ${ATEVA_HOOK_MARKER}`
      : `${shellQuote(executable)} hooks ingest --provider ${protocolProvider} --event ${shellQuote(event)} # ${ATEVA_HOOK_MARKER}`;
  return {
    type: 'command',
    command,
    ...(provider === 'codex' ? { timeout: codexHookTimeoutSeconds(event) } : {}),
  };
}

function ownedCommands(config: ConfigShape, provider: IntegrationProvider): Set<string> {
  const owned = new Set<string>();
  if (!isRecord(config.hooks)) return owned;
  for (const [event, rawGroups] of Object.entries(config.hooks)) {
    if (!Array.isArray(rawGroups)) continue;
    for (const group of rawGroups) {
      if (!isHookGroup(group)) continue;
      if (group.hooks.some((hook) => isOwnedHook(hook, provider, event))) owned.add(event);
    }
  }
  return owned;
}

function isOwnedHook(hook: HookCommand, provider: IntegrationProvider, event: string): boolean {
  const protocolProvider = providerDefinition(provider).protocolProvider;
  // The executable path is intentionally variable across npm/global installs,
  // but the complete argument shape and terminal ownership marker must match.
  // This avoids treating an arbitrary command that merely mentions the marker
  // as an Ateva-owned hook.
  const escapedProvider = escapeRegExp(protocolProvider);
  const escapedEvent = escapeRegExp(event);
  const escapedMarker = escapeRegExp(ATEVA_HOOK_MARKER);
  return new RegExp(
    `^.+\\s+hooks\\s+ingest\\s+--provider\\s+${escapedProvider}\\s+--event\\s+(?:'${escapedEvent}'|"${escapedEvent}")\\s+(?:#|&&\\s+rem)\\s+${escapedMarker}$`,
  ).test(hook.command.trim());
}

function isHookGroup(value: unknown): value is HookGroup {
  if (!isRecord(value) || !Array.isArray(value.hooks)) return false;
  return value.hooks.every(
    (hook) => isRecord(hook) && hook.type === 'command' && typeof hook.command === 'string',
  );
}

function hasManagedLock(config: ConfigShape): boolean {
  return config.managedBy === 'enterprise' || config.readOnly === true || config.locked === true;
}

function createBackup(file: string, contents: string, now: Date): string {
  const backup = `${file}.ateva-backup.${now.toISOString().replace(/[:.]/g, '-')}-${process.pid}-${randomUUID()}`;
  fs.writeFileSync(backup, contents, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(backup, 0o600);
  } catch {
    // Best effort on filesystems without POSIX permissions.
  }
  return backup;
}

function countBackups(file: string): number {
  try {
    return fs
      .readdirSync(path.dirname(file))
      .filter((name) => name.startsWith(`${path.basename(file)}.ateva-backup.`)).length;
  } catch {
    return 0;
  }
}

function hashConfig(config: ConfigShape): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

function cloneRecord(value: ConfigShape): ConfigShape {
  return JSON.parse(JSON.stringify(value)) as ConfigShape;
}

function resolveExecutable(): string {
  const explicit = (
    process.env.ATEVA_CLI_EXECUTABLE ?? process.env.WAITLAYER_CLI_EXECUTABLE
  )?.trim();
  if (explicit) return explicit;
  if (process.argv[1]) return path.resolve(process.argv[1]);
  return 'ateva';
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

/**
 * Quote one argument for the Windows argv parser (CommandLineToArgvW): double
 * the backslashes that precede a quote or the closing quote, then escape the
 * quote. A path like `C:\tools\` would otherwise escape its own closing quote.
 */
export function windowsQuote(value: string): string {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isRecord(value: unknown): value is ConfigShape {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isFileError(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === code);
}

function capabilityForStatus(status: IntegrationStatus): IntegrationCapability {
  if (status === 'active') return 'native';
  if (status === 'disabled') return 'disabled';
  if (status === 'not_installed') return 'wrapper';
  return 'degraded';
}

function readState(file: string): { disabled?: boolean; configHash?: string } | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Line diff between two configs, rendered as unified-style `+`/`-`/` ` lines.
 *
 * Uses a real LCS rather than a set difference over lines. A set difference
 * looks correct on the common case (Ateva only ever appends owned entries) and
 * then misreports the case that actually matters: a config whose keys moved,
 * where every shared line appears as both an addition and a deletion and the
 * operator cannot see what genuinely changed.
 *
 * Context is trimmed to a few lines around each hunk so a large provider config
 * does not bury the change.
 */
export function diffJsonLines(before: unknown, after: unknown, context = 3): string[] {
  const left = JSON.stringify(before, null, 2).split('\n');
  const right = JSON.stringify(after, null, 2).split('\n');
  if (left.join('\n') === right.join('\n')) return [];

  // lcs[i][j] = length of the longest common subsequence of left[i:] / right[j:]
  const lcs: number[][] = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lcs[i][j] =
        left[i] === right[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const all: string[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      all.push(`  ${left[i]}`);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      all.push(`- ${left[i]}`);
      i += 1;
    } else {
      all.push(`+ ${right[j]}`);
      j += 1;
    }
  }
  while (i < left.length) all.push(`- ${left[i++]}`);
  while (j < right.length) all.push(`+ ${right[j++]}`);

  const keep = new Set<number>();
  all.forEach((line, index) => {
    if (line.startsWith('  ')) return;
    for (let k = index - context; k <= index + context; k += 1) {
      if (k >= 0 && k < all.length) keep.add(k);
    }
  });

  const trimmed: string[] = [];
  let previous = -1;
  for (const index of [...keep].sort((a, b) => a - b)) {
    if (previous !== -1 && index > previous + 1) trimmed.push('  ...');
    trimmed.push(all[index]);
    previous = index;
  }
  return trimmed;
}
