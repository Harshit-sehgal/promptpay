import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ATEVA_HOOK_MARKER,
  diffJsonLines,
  HookConfigManager,
  resolveCodexHooksPath,
  windowsQuote,
} from './hook-config';

const temporaryDirectories: string[] = [];

function makeManager(
  initial: Record<string, unknown> | string | undefined,
  provider: 'claude-code' | 'codex' = 'claude-code',
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ateva-hooks-'));
  temporaryDirectories.push(home);
  const configPath = path.join(
    home,
    provider === 'claude-code' ? '.claude/settings.json' : '.codex/hooks.json',
  );
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  if (initial !== undefined) {
    fs.writeFileSync(
      configPath,
      typeof initial === 'string' ? initial : `${JSON.stringify(initial, null, 2)}\n`,
    );
  }
  return {
    manager: new HookConfigManager({
      homeDir: home,
      stateDir: path.join(home, '.config', 'ateva'),
      configPaths: { [provider]: configPath },
      executable: '/opt/ateva',
      now: () => new Date('2026-08-04T12:00:00.000Z'),
    }),
    configPath,
    home,
  };
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('HookConfigManager', () => {
  it('creates a user-level config and owns all expected Claude hook entries', () => {
    const { manager, configPath } = makeManager(undefined);
    const result = manager.install('claude-code');

    expect(result.status).toBe('active');
    expect(result.changed).toBe(true);
    expect(result.backupPath).toBeUndefined();
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    };
    expect(Object.keys(saved.hooks)).toHaveLength(result.expectedEvents.length);
    expect(JSON.stringify(saved)).toContain(ATEVA_HOOK_MARKER);
    expect(JSON.stringify(saved)).not.toContain('prompt');
  });

  it('merges without replacing unrelated provider hooks and creates a protected backup', () => {
    const existing = {
      permissions: { allow: ['Bash'] },
      hooks: {
        SessionStart: [
          { matcher: 'custom', hooks: [{ type: 'command', command: 'custom-start' }] },
        ],
      },
    };
    const { manager, configPath } = makeManager(existing);
    const result = manager.install('claude-code');

    expect(result.status).toBe('active');
    expect(result.backupPath).toBeTruthy();
    expect(fs.existsSync(result.backupPath as string)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8')) as typeof existing;
    expect(saved.permissions).toEqual(existing.permissions);
    expect(saved.hooks.SessionStart[0].hooks[0].command).toBe('custom-start');
    expect(JSON.stringify(saved)).toContain(ATEVA_HOOK_MARKER);
    expect(fs.statSync(result.backupPath as string).mode & 0o777).toBe(0o600);
  });

  it('is idempotent and repair restores a removed owned entry without touching custom hooks', () => {
    const { manager, configPath } = makeManager({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'custom' }] }] },
    });
    const first = manager.install('claude-code');
    const second = manager.install('claude-code');
    expect(first.changed).toBe(true);
    expect(second.changed).toBe(false);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    config.hooks.SessionStart = [{ hooks: [{ type: 'command', command: 'custom' }] }];
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    expect(manager.status('claude-code').status).toBe('degraded');
    expect(manager.repair('claude-code').status).toBe('active');
    expect(JSON.stringify(JSON.parse(fs.readFileSync(configPath, 'utf8')))).toContain('custom');
  });

  it('uninstalls only Ateva-owned commands and leaves custom hooks', () => {
    const { manager, configPath } = makeManager(undefined);
    manager.install('claude-code');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      hooks: { SessionStart: Array<{ hooks: Array<Record<string, string>> }> };
    };
    config.hooks.SessionStart[0].hooks.push({ type: 'command', command: 'custom-after' });
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    const result = manager.uninstall('claude-code');
    expect(result.status).toBe('not_installed');
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      hooks: { SessionStart: unknown[] };
    };
    expect(JSON.stringify(saved)).not.toContain(ATEVA_HOOK_MARKER);
    expect(JSON.stringify(saved)).toContain('custom-after');
  });

  it('refuses unsupported event shapes instead of overwriting them', () => {
    const { manager, configPath } = makeManager({ hooks: { SessionStart: { unexpected: true } } });
    const result = manager.install('claude-code');
    expect(result.status).toBe('degraded');
    expect(fs.readFileSync(configPath, 'utf8')).toContain('unexpected');
  });

  it('reports malformed and managed configurations as degraded instead of overwriting them', () => {
    const malformed = makeManager('{not-json');
    expect(malformed.manager.install('claude-code')).toMatchObject({
      status: 'degraded',
      changed: false,
    });
    expect(fs.readFileSync(malformed.configPath, 'utf8')).toBe('{not-json');

    const managed = makeManager({ managedBy: 'enterprise', hooks: {} });
    const result = managed.manager.install('claude-code');
    expect(result.status).toBe('managed');
    expect(result.reason).toContain('managed');
    expect(JSON.parse(fs.readFileSync(managed.configPath, 'utf8'))).toEqual({
      managedBy: 'enterprise',
      hooks: {},
    });
  });

  it('persists disabled state and restores the native capability across manager instances', () => {
    const first = makeManager(undefined);
    expect(first.manager.install('claude-code').status).toBe('active');
    expect(first.manager.setDisabled('claude-code', true)).toMatchObject({
      status: 'disabled',
      capability: 'disabled',
    });

    const second = new HookConfigManager({
      homeDir: first.home,
      stateDir: path.join(first.home, '.config', 'ateva'),
      configPaths: { 'claude-code': first.configPath },
      executable: '/opt/ateva',
      now: () => new Date('2026-08-04T12:00:00.000Z'),
    });
    expect(second.status('claude-code')).toMatchObject({
      status: 'disabled',
      capability: 'disabled',
    });
    expect(second.setDisabled('claude-code', false)).toMatchObject({
      status: 'active',
      capability: 'native',
    });
  });

  it('installs every Codex hook as an observational command with a timeout', () => {
    const { manager, configPath } = makeManager(
      { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send done' }] }] } },
      'codex',
    );
    const result = manager.install('codex');
    expect(result).toMatchObject({ status: 'active', capability: 'native', missingEvents: [] });
    expect(result.note).toContain('/hooks');
    expect(result.backupPath).toBeDefined();

    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string; timeout?: number }> }>>;
    };
    expect(Object.keys(saved.hooks).sort()).toEqual(
      [
        'Interrupt',
        'PermissionRequest',
        'PostToolUse',
        'PreToolUse',
        'SessionEnd',
        'SessionStart',
        'Stop',
        'SubagentStart',
        'SubagentStop',
        'UserPromptSubmit',
      ].sort(),
    );
    expect(saved.hooks.Stop[0].hooks[0].command).toBe('notify-send done');
    const ours = saved.hooks.Stop[1].hooks[0];
    expect(ours.command).toBe(
      `'/opt/ateva' hooks ingest --provider codex_cli --event 'Stop' # ${ATEVA_HOOK_MARKER}`,
    );
    expect(ours.timeout).toBe(10);
    expect(saved.hooks.SessionEnd[0].hooks[0].timeout).toBe(3);
    expect(saved.hooks.Interrupt[0].hooks[0].timeout).toBe(3);
  });

  it('reinstalls Codex idempotently and uninstalls only the Ateva entries', () => {
    const { manager, configPath } = makeManager(
      { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send done' }] }] } },
      'codex',
    );
    manager.install('codex');
    expect(manager.install('codex').changed).toBe(false);
    expect(manager.plan('codex').diff).toEqual([]);
    const removed = manager.uninstall('codex');
    expect(removed).toMatchObject({ changed: true, installed: false });
    expect(removed.note).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send done' }] }] },
    });
  });

  it('can disable Codex without touching its hooks file', () => {
    const { manager, configPath } = makeManager(undefined, 'codex');
    manager.install('codex');
    const before = fs.readFileSync(configPath, 'utf8');
    expect(manager.setDisabled('codex', true).status).toBe('disabled');
    expect(manager.isDisabled('codex')).toBe(true);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
  });

  it('refuses to rewrite a Codex hooks file that is not valid JSON', () => {
    const { manager, configPath } = makeManager('{ not json', 'codex');
    expect(manager.install('codex').status).toBe('degraded');
    expect(fs.readFileSync(configPath, 'utf8')).toBe('{ not json');
  });

  describe('Codex hooks file location (developers.openai.com/codex/hooks)', () => {
    it('uses ~/.codex/hooks.json, never config.json', () => {
      expect(resolveCodexHooksPath('/home/dev', {})).toBe(
        path.join('/home/dev', '.codex', 'hooks.json'),
      );
    });

    it('follows CODEX_HOME when it is set', () => {
      expect(resolveCodexHooksPath('/home/dev', { CODEX_HOME: '/opt/codex' })).toBe(
        path.join('/opt/codex', 'hooks.json'),
      );
    });

    it('ignores a blank CODEX_HOME', () => {
      expect(resolveCodexHooksPath('/home/dev', { CODEX_HOME: '  ' })).toBe(
        path.join('/home/dev', '.codex', 'hooks.json'),
      );
    });

    it('installs into $CODEX_HOME/hooks.json, never config.json', () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ateva-codex-home-'));
      temporaryDirectories.push(home);
      const codexHome = path.join(home, 'custom-codex');
      const manager = new HookConfigManager({
        homeDir: home,
        stateDir: path.join(home, '.config', 'ateva'),
        executable: '/usr/bin/ateva',
        env: { CODEX_HOME: codexHome },
      });
      expect(manager.install('codex').status).toBe('active');
      expect(fs.existsSync(path.join(codexHome, 'hooks.json'))).toBe(true);
      expect(fs.existsSync(path.join(home, '.codex', 'hooks.json'))).toBe(false);
      expect(fs.existsSync(path.join(home, '.codex', 'config.json'))).toBe(false);
    });
  });

  it('plans an install without writing the config, the state file, or a backup', () => {
    const { manager, configPath, home } = makeManager({ existingKey: 'keep-me' });
    const before = fs.readFileSync(configPath, 'utf8');

    const planned = manager.plan('claude-code');

    expect(planned.changed).toBe(true);
    expect(planned.diff.some((line) => line.startsWith('+ '))).toBe(true);
    // Nothing on disk moved: not the config, not the backup, not the state.
    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(home, '.config', 'ateva'))).toBe(false);
    expect(fs.readdirSync(path.dirname(configPath)).filter((f) => f.includes('backup'))).toEqual(
      [],
    );
  });

  it('plans exactly the install that install() then performs', () => {
    // The dry-run and the real path share resolveInstall(), and this is the
    // regression test for that: a preview that disagrees with the write is
    // worse than no preview, because the operator approved the wrong thing.
    const planned = makeManager({ existingKey: 'keep-me' });
    const applied = makeManager({ existingKey: 'keep-me' });

    const plan = planned.manager.plan('claude-code');
    const install = applied.manager.install('claude-code');

    expect(plan.changed).toBe(install.changed);
    expect(plan.status).toBe(install.status);
    expect(plan.ownedEntries).toBe(install.ownedEntries);
    expect(plan.missingEvents).toEqual(install.missingEvents);

    // Applying the plan's own config reproduces the file install() wrote.
    const written = JSON.parse(fs.readFileSync(applied.configPath, 'utf8'));
    expect(written.existingKey).toBe('keep-me');
    const rendered = plan.diff.filter((line) => !line.startsWith('- ')).join('\n');
    expect(rendered).toContain(ATEVA_HOOK_MARKER);
  });

  it('reports an empty diff when the hooks are already installed', () => {
    const { manager, configPath } = makeManager({});
    manager.install('claude-code');
    const after = fs.readFileSync(configPath, 'utf8');

    const planned = manager.plan('claude-code');

    expect(planned.changed).toBe(false);
    expect(planned.diff).toEqual([]);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(after);
  });

  it('plans prospective active status rather than stale drift and clears orphaned state on uninstall', () => {
    const { manager, configPath } = makeManager({});
    manager.install('claude-code');
    // User manually clears hooks without running uninstall first
    fs.writeFileSync(configPath, '{}\n');
    expect(manager.status('claude-code').status).toBe('degraded');
    expect(manager.plan('claude-code').status).toBe('active');
    const uninstalled = manager.uninstall('claude-code');
    expect(uninstalled.status).toBe('not_installed');
    expect(manager.status('claude-code').status).toBe('not_installed');
  });

  it('refuses to plan against a managed or locked provider config', () => {
    const { manager, configPath } = makeManager({ managedBy: 'enterprise', hooks: {} });
    const before = fs.readFileSync(configPath, 'utf8');

    const planned = manager.plan('claude-code');

    expect(planned.diff).toEqual([]);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
  });
});

describe('diffJsonLines', () => {
  it('returns nothing for identical configs', () => {
    expect(diffJsonLines({ a: 1 }, { a: 1 })).toEqual([]);
  });

  it('marks additions and removals', () => {
    const diff = diffJsonLines({ a: 1 }, { a: 1, b: 2 });
    expect(diff.some((line) => line.startsWith('+') && line.includes('"b"'))).toBe(true);
    expect(diff.some((line) => line.startsWith('-') && line.includes('"b"'))).toBe(false);
  });

  it('reports a removed duplicate that a set-difference diff would miss entirely', () => {
    // The concrete reason this is an LCS and not a set difference over lines.
    // Both configs contain the line `    "x": 1,` so a set difference sees the
    // line in both and reports no change, even though one copy was removed.
    const before = { a: { x: 1, y: 0 }, b: { x: 1, y: 0 } };
    const after = { a: { x: 1, y: 0 }, b: { y: 0 } };
    const diff = diffJsonLines(before, after);
    expect(diff.filter((line) => line.startsWith('- ') && line.includes('"x"'))).toHaveLength(1);
  });

  it('elides distant context so a large config does not bury the changes', () => {
    const before: Record<string, number> = {};
    for (let i = 0; i < 60; i += 1) before[`key${i}`] = i;
    // Two changes far apart: the untouched middle must be elided, not printed.
    const after = { ...before, key0: 999, key59: 999 };
    const diff = diffJsonLines(before, after);
    expect(diff).toContain('  ...');
    expect(diff.length).toBeLessThan(30);
  });
});

describe('windowsQuote', () => {
  it('follows the Windows argv rules for quotes and backslashes', () => {
    expect(windowsQuote('C:\\Program Files\\ateva.exe')).toBe('"C:\\Program Files\\ateva.exe"');
    // A trailing backslash is doubled so it does not escape the closing quote.
    expect(windowsQuote('C:\\tools\\')).toBe('"C:\\tools\\\\"');
    // Backslashes before an embedded quote are doubled, then the quote escaped.
    expect(windowsQuote('a\\"b')).toBe('"a\\\\\\"b"');
    expect(windowsQuote('say "hi"')).toBe('"say \\"hi\\""');
  });
});
