import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (event: unknown) => void;

const mock = vi.hoisted(() => ({
  on: {} as Record<string, (event: unknown) => void>,
  window: { activeTextEditor: undefined as unknown, terminals: [] as unknown[] },
}));

vi.mock('vscode', () => {
  const capture = (name: string) =>
    vi.fn((listener: Listener) => {
      mock.on[name] = listener;
      return { dispose: vi.fn() };
    });
  return {
    workspace: { onDidChangeTextDocument: capture('edit') },
    window: Object.assign(mock.window, {
      onDidChangeWindowState: capture('windowState'),
      onDidOpenTerminal: capture('openTerminal'),
      onDidCloseTerminal: capture('closeTerminal'),
      onDidChangeActiveTextEditor: capture('activeEditor'),
    }),
    tasks: { onDidStartTask: capture('taskStart'), onDidEndTask: capture('taskEnd') },
  };
});

import { DetectorSignal, WaitStateDetector } from './wait-detector';

const TIMEOUT = 15_000;
const fileEdit = { document: { uri: { scheme: 'file' } } };

describe('WaitStateDetector — wait lifecycle', () => {
  let detector: WaitStateDetector;
  let signals: DetectorSignal[];

  beforeEach(() => {
    vi.useFakeTimers();
    mock.on = {};
    mock.window.activeTextEditor = {};
    detector = new WaitStateDetector({ getInactivityTimeoutMs: () => TIMEOUT });
    signals = [];
    detector.onSignal((s) => signals.push(s));
    detector.start({ subscriptions: [] } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const starts = () => signals.filter((s) => s.type === 'wait_start').map((s) => s.event.tool);
  const ends = () => signals.filter((s) => s.type === 'wait_end').map((s) => s.event.waitStateId);

  it('keeps watching for inactivity after the window was unfocused during a check', () => {
    mock.on.windowState({ focused: false });
    vi.advanceTimersByTime(TIMEOUT); // the check runs while unfocused
    mock.on.windowState({ focused: true });
    vi.advanceTimersByTime(TIMEOUT * 2); // the user is back, reading, not typing

    expect(starts()).toEqual(['inactivity']);
  });

  it('does not let the terminal timer end a later wait', () => {
    mock.on.closeTerminal({});
    const terminalWait = signals[0].event.waitStateId;
    detector.endManualWait();
    detector.triggerManualWait('codex');

    vi.advanceTimersByTime(3_000);

    expect(ends()).toEqual([terminalWait]);
  });

  it('does not let a task end close a wait the task did not start', () => {
    mock.on.taskStart({});
    const taskWait = signals[0].event.waitStateId;
    detector.endManualWait(); // the user ended it (or typed through it)
    detector.triggerManualWait('codex');

    mock.on.taskEnd({});

    expect(ends()).toEqual([taskWait]);
  });

  it('ends a wait on a quick burst of typing, not on edits minutes apart', () => {
    detector.triggerManualWait('codex');
    for (let i = 0; i < 3; i++) {
      mock.on.edit(fileEdit);
      vi.advanceTimersByTime(60_000);
    }
    expect(ends()).toEqual([]);

    mock.on.edit(fileEdit);
    mock.on.edit(fileEdit);
    mock.on.edit(fileEdit);
    expect(ends()).toHaveLength(1);
  });

  it('ignores empty contentChanges events (file saves / dirty flips) during wait and idle', () => {
    const emptySave = { document: { uri: { scheme: 'file' } }, contentChanges: [] };
    detector.triggerManualWait('codex');
    mock.on.edit(emptySave);
    mock.on.edit(emptySave);
    mock.on.edit(emptySave);
    expect(ends()).toEqual([]);

    detector.endManualWait();
    vi.advanceTimersByTime(TIMEOUT - 100);
    // An empty-change save event must not push out the idle deadline.
    mock.on.edit(emptySave);
    vi.advanceTimersByTime(200);
    expect(starts()).toEqual(['codex', 'inactivity']);
  });

  it('does not reset editsDuringWait on editor switch during an active wait', () => {
    detector.triggerManualWait('codex');
    mock.on.edit(fileEdit);
    mock.on.edit(fileEdit);
    mock.on.activeEditor?.({});
    mock.on.edit(fileEdit);
    expect(ends()).toHaveLength(1);
  });

  it('prevents post-dispose endWait or manual trigger from re-arming timers', () => {
    const subscriptions: Array<{ dispose: () => void }> = [];
    const localDetector = new WaitStateDetector({ getInactivityTimeoutMs: () => TIMEOUT });
    const localSignals: DetectorSignal[] = [];
    localDetector.onSignal((s) => localSignals.push(s));
    localDetector.start({ subscriptions } as never);
    subscriptions.forEach((d) => d.dispose());

    expect(localDetector.triggerManualWait('codex')).toBe('');
    localDetector.endManualWait();
    vi.advanceTimersByTime(TIMEOUT * 2);
    expect(localSignals).toHaveLength(0);
  });
});
