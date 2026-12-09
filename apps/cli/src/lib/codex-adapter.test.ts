import { describe, expect, it } from 'vitest';

import {
  adaptCodexHook,
  CODEX_ADAPTER_VERSION,
  CODEX_HOOK_EVENTS,
  codexHookTimeoutSeconds,
  codexToolFamily,
  getCodexCapabilityStatus,
} from './codex-adapter';
import { normalizeHookEvent } from './hook-ingestion';

const NOW = new Date('2026-12-07T10:00:00.750Z');

// Shaped like the documented Codex hook stdin (developers.openai.com/codex/hooks).
const base = {
  session_id: 'codex-session-1',
  transcript_path: '/home/dev/.codex/sessions/rollout.jsonl',
  cwd: '/home/dev/private-repo',
  hook_event_name: 'PreToolUse',
  model: 'gpt-5-codex',
  permission_mode: 'on-request',
};

describe('Codex adapter', () => {
  it('reports native support with the user-trust step', () => {
    expect(getCodexCapabilityStatus('/home/user/.codex/hooks.json')).toEqual({
      provider: 'codex_cli',
      adapterVersion: CODEX_ADAPTER_VERSION,
      supported: true,
      trustStatus: 'user_trust_required',
      reason: expect.stringContaining('/hooks'),
      configPath: '/home/user/.codex/hooks.json',
    });
  });

  it('projects only safe fields and never returns private payload content', () => {
    const result = adaptCodexHook(
      'PreToolUse',
      {
        ...base,
        turn_id: 'turn-1',
        tool_name: 'exec_command',
        tool_use_id: 'call-1',
        tool_input: { command: 'cat ~/.ssh/id_ed25519' },
        prompt: 'private prompt',
        last_assistant_message: 'private answer',
      },
      NOW,
    );
    expect(result).toEqual({
      providerEvent: 'PreToolUse',
      adapterVersion: CODEX_ADAPTER_VERSION,
      input: {
        session_id: 'codex-session-1',
        turn_id: 'turn-1',
        event_id: 'call-1',
        toolFamily: 'shell',
        permission_mode: 'on-request',
      },
    });
    const text = JSON.stringify(result);
    for (const secret of [
      'id_ed25519',
      'private prompt',
      'private answer',
      'private-repo',
      'rollout',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('maps a subagent id to the task and defaults PostToolUse to success', () => {
    expect(adaptCodexHook('SubagentStart', { ...base, agent_id: 'agent-7' }, NOW)?.input).toEqual({
      session_id: 'codex-session-1',
      task_id: 'agent-7',
      permission_mode: 'on-request',
    });
    expect(
      adaptCodexHook('PostToolUse', { ...base, tool_use_id: 'c', tool_name: 'apply_patch' }, NOW)
        ?.input,
    ).toMatchObject({ success: true, toolFamily: 'editor' });
    expect(
      adaptCodexHook('PostToolUse', { ...base, tool_use_id: 'c', success: false }, NOW)?.input,
    ).toMatchObject({ success: false });
  });

  it('stamps a whole-second time on tool events that lack a tool_use_id', () => {
    expect(
      adaptCodexHook('PermissionRequest', { ...base, turn_id: 't' }, NOW)?.input,
    ).toMatchObject({ timestamp: '2026-12-07T10:00:00.000Z' });
    expect(adaptCodexHook('Stop', { ...base, turn_id: 't' }, NOW)?.input).not.toHaveProperty(
      'timestamp',
    );
  });

  it('rejects unknown events and non-object payloads', () => {
    expect(adaptCodexHook('PreCompact', base)).toBeNull();
    expect(adaptCodexHook('SessionStart', null)).toBeNull();
    expect(adaptCodexHook('SessionStart', ['x'])).toBeNull();
  });

  it('ignores oversized identifiers and permission modes', () => {
    const result = adaptCodexHook('SessionStart', {
      session_id: 'x'.repeat(513),
      permission_mode: 'y'.repeat(65),
    });
    expect(result?.input).toEqual({});
  });

  it('maps Codex tool names to coarse families', () => {
    expect(codexToolFamily('exec_command')).toBe('shell');
    expect(codexToolFamily('local_shell')).toBe('shell');
    expect(codexToolFamily('apply_patch')).toBe('editor');
    expect(codexToolFamily('web_search')).toBe('network');
    expect(codexToolFamily('mcp__github__list_prs')).toBe('mcp');
    expect(codexToolFamily('update_plan')).toBe('other');
    expect(codexToolFamily(undefined)).toBeUndefined();
  });

  it('keeps shutdown hooks inside the Codex 3 second cap', () => {
    expect(codexHookTimeoutSeconds('SessionEnd')).toBe(3);
    expect(codexHookTimeoutSeconds('Interrupt')).toBe(3);
    expect(codexHookTimeoutSeconds('Stop')).toBe(10);
  });

  it('turns every subscribed event into a canonical lifecycle event', () => {
    for (const event of CODEX_HOOK_EVENTS) {
      const adapted = adaptCodexHook(event, { ...base, turn_id: 't', tool_use_id: 'c' }, NOW);
      expect(adapted, event).not.toBeNull();
      const normalized = normalizeHookEvent({
        provider: 'codex_cli',
        providerEvent: adapted!.providerEvent,
        input: adapted!.input,
        installationId: 'installation-123456789',
        deviceId: '11111111-1111-4111-8111-111111111111',
        identifierSecret: 'device-secret',
        environmentKind: 'test',
        now: NOW,
      });
      expect(normalized?.eventType, event).toBeTruthy();
    }
  });
});
