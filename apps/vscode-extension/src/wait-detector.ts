import * as crypto from 'crypto';
import * as vscode from 'vscode';

import { mapToolToSignals, resolveAdapter } from './detector-adapters';

export interface WaitStateDetectorOptions {
  /** Callback to read the configurable inactivity timeout (ms). Default 15_000. */
  getInactivityTimeoutMs: () => number;
  /**
   * Returns the set of disabled detector signal sources (P1.17 / P1.18). A
   * wait from a disabled source is never started. Default: all enabled.
   */
  getDisabledSources?: () => readonly string[];
  /**
   * Returns true when NEW waits should be suppressed (P1.18 false-positive
   * cooldown). When true, `enterWait` refuses to start a fresh wait.
   */
  isSuppressed?: (now: number) => boolean;
}

export type WaitSignal =
  | { type: 'ai_generation'; details?: string }
  | { type: 'command_execution'; details?: string }
  | { type: 'active_task'; details?: string }
  | { type: 'lifecycle_event'; details?: string }
  | { type: 'inactivity'; details?: string };

/** Version of the detector, sent with each wait_state_start so the server can
 *  attribute confidence computation to a known detector build. */
export const DETECTOR_VERSION = '1.0.0';

export interface WaitStateEvent {
  startTime: number;
  durationMs: number;
  tool: string;
  waitStateId: string;
  /** Categorized signals describing the cause of the wait. */
  signals: WaitSignal[];
  /** Version of the detector that produced these signals. */
  detectorVersion: string;
  /**
   * When true the wait is a local-only "shadow" detection excluded from
   * monetization. Generic inactivity is a weak heuristic, not proof of AI
   * generation, so an inactivity-only wait is shadowed until corroborated by
   * a stronger signal (ai_generation / task / terminal, …). Adapters may also
   * force this via `DetectorAdapter.shadowOnly`.
   */
  shadow?: boolean;
  /**
   * When true the wait was reported manually by the user (P1 #12:
   * `ateva.triggerManualWait`). Manual waits are ALWAYS shadow waits —
   * they are a diagnostics / shadow-mode feedback channel and must never
   * become billable automatically.
   */
  manual?: boolean;
}

/**
 * Signals that are emitted during wait-state lifecycle.
 */
export type DetectorSignal =
  { type: 'wait_start'; event: WaitStateEvent } | { type: 'wait_end'; event: WaitStateEvent };

/**
 * Detects "wait states" when AI coding assistants appear to be thinking.
 *
 * VS Code API constraints: extensions cannot read other extensions' status bar
 * items, nor read arbitrary terminal output. So we use a multi-signal approach:
 *
 *  1. Editor inactivity — if the user has stopped typing for a threshold
 *     while the window is focused, it likely means they are reading AI output.
 *  2. Window state — when the user returns to VS Code after a brief switch
 *     away, they were probably waiting for AI elsewhere.
 *  3. Task execution — AI extensions often register tasks; task start/end
 *     gives a strong signal.
 *  4. Own status bar item — our extension's status bar text is the only text
 *     we control, but we can watch for other extensions updating their items
 *     indirectly via the editor/terminal state changes they trigger.
 *
 * Frequency caps and quiet hours are enforced externally (in extension.ts),
 * so the detector fires unfiltered — the caller applies policy.
 */
export class WaitStateDetector {
  private listeners: Array<(e: WaitStateEvent) => void> = [];
  private signalListeners: Array<(s: DetectorSignal) => void> = [];
  private disposables: vscode.Disposable[] = [];

  // ── Editor inactivity tracking ──
  private inactivityTimer?: NodeJS.Timeout;
  private burstTimer?: NodeJS.Timeout;
  private lastEditTime = 0;
  private getInactivityTimeoutMs: () => number;
  /** Whether the active wait is a shadow (non-monetizable) detection. */
  private waitShadow = false;
  /** Whether the active wait was manually reported (always shadow). */
  private waitManual = false;

  /** Tracks whether we are currently inside an inferred wait state. */
  private inWait = false;
  private waitStart = 0;
  private waitStateId = '';
  /** The tool/cause that triggered the current wait; retained for endWait. */
  private waitTool = '';
  private windowFocused = vscode.window?.state?.focused ?? true;
  private disposed = false;
  /** Tracks consecutive "human-like" edit count during a wait — a single
   *  programmatic insertion (AI inline completion) does NOT terminate the
   *  wait; multiple edits in quick succession (real user typing) do. */
  private editsDuringWait = 0;
  private lastWaitEditTime = 0;
  /** Disabled signal sources (P1.17 / P1.18). */
  private getDisabledSources: () => readonly string[] = () => [];
  /** Suppression predicate (P1.18 false-positive cooldown). */
  private isSuppressedNow: ((now: number) => boolean) | undefined;

  // ── Task monitoring ──
  private activeTaskCount = 0;
  /** The wait a task started, so only that wait is ended by the task end. */
  private taskWaitId = '';

  constructor(options?: WaitStateDetectorOptions) {
    this.getInactivityTimeoutMs = options?.getInactivityTimeoutMs ?? (() => 15_000);
    this.getDisabledSources = options?.getDisabledSources ?? (() => []);
    this.isSuppressedNow = options?.isSuppressed;
  }

  onWaitStateStart(fn: (e: WaitStateEvent) => void) {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  onSignal(fn: (s: DetectorSignal) => void) {
    this.signalListeners.push(fn);
    return () => {
      this.signalListeners = this.signalListeners.filter((l) => l !== fn);
    };
  }

  start(context: vscode.ExtensionContext) {
    this.disposed = false;
    this.windowFocused = vscode.window?.state?.focused ?? true;
    // ── 1. Editor change tracking ──
    this.lastEditTime = Date.now();
    const editListener = vscode.workspace.onDidChangeTextDocument((e) => {
      // Only file/untitled documents — ignore output/terminal schemes.
      if (!(e.document.uri.scheme === 'file' || e.document.uri.scheme === 'untitled')) return;
      // Ignore save / dirty-state metadata notifications with zero text edits.
      if (Array.isArray(e.contentChanges) && e.contentChanges.length === 0) return;

      // Update baseline even during a wait — this moves the idle clock.
      this.lastEditTime = Date.now();

      if (this.inWait) {
        // A single edit could be an AI inline completion (programmatic).
        // Require a burst of human edits (~3 or more) in quick succession
        // before concluding that the user resumed typing. Every edit
        // increments a counter; when it reaches the burst threshold we
        // end the wait. The counter decays after a short window so
        // scattered single insertions don't accumulate.
        const now = Date.now();
        if (now - this.lastWaitEditTime > EDIT_BURST_WINDOW_MS) this.editsDuringWait = 0;
        this.lastWaitEditTime = now;
        this.editsDuringWait++;
        if (this.editsDuringWait >= 3) {
          this.endWait();
        }
      } else {
        this.scheduleInactivityCheck();
      }
    });
    this.disposables.push(editListener);

    // ── 2. Window focus tracking ──
    const windowListener = vscode.window.onDidChangeWindowState((state) => {
      this.windowFocused = state.focused;
      if (state.focused) {
        // User came back — reset the inactivity baseline and restart the
        // loop: a check that ran while unfocused returned without
        // rescheduling, which stopped inactivity detection until the next edit.
        this.lastEditTime = Date.now();
        if (!this.inWait) this.scheduleInactivityCheck();
      }
    });
    this.disposables.push(windowListener);

    // ── 3. Task execution monitoring ──
    const taskStartListener = vscode.tasks.onDidStartTask((_e) => {
      this.activeTaskCount++;
      if (this.activeTaskCount === 1 && !this.inWait) {
        this.taskWaitId = this.enterWait('task');
      }
    });
    const taskEndListener = vscode.tasks.onDidEndTask((_e) => {
      this.activeTaskCount = Math.max(0, this.activeTaskCount - 1);
      if (this.activeTaskCount === 0 && this.taskWaitId) {
        // End only the wait this task started. A task start always enters a
        // wait, so its end must leave it (or `inWait` stays stuck), but if
        // that wait already ended, a later wait is not the task's to close.
        const id = this.taskWaitId;
        this.taskWaitId = '';
        if (this.inWait && this.waitStateId === id) this.endWait();
      }
    });
    this.disposables.push(taskStartListener, taskEndListener);

    // ── 4. Terminal monitoring ──
    // Watch for new terminals and track when they are created/hidden
    vscode.window.terminals.forEach((t) => {
      this.trackTerminal(t);
    });
    const termOpenListener = vscode.window.onDidOpenTerminal((t) => {
      this.trackTerminal(t);
    });
    const termCloseListener = vscode.window.onDidCloseTerminal((_) => {
      // Terminal burst activity often precedes AI output. Only treat it as a
      // wait when the user is actually coding (a focused, active text editor)
      // — otherwise terminal-only work (builds, logs, shells) would wrongly
      // trigger ads. This ties the terminal signal to a real coding context.
      if (!this.inWait && this.windowFocused && vscode.window.activeTextEditor) {
        const id = this.enterWait('terminal');
        // Short wait — terminal activity bursts are brief. Tracked so the
        // timer cannot fire after the detector is disposed, and it ends only
        // the terminal wait, never a wait that started after it.
        if (this.burstTimer) clearTimeout(this.burstTimer);
        this.burstTimer = setTimeout(() => {
          if (this.inWait && this.waitStateId === id) this.endWait();
        }, 3_000);
      }
    });
    this.disposables.push(termOpenListener, termCloseListener);

    // ── 5. Active editor change (user switching contexts) ──
    const editorChangeListener = vscode.window.onDidChangeActiveTextEditor((_) => {
      // Switching editors often means the user is navigating while AI works
      this.lastEditTime = Date.now();
      if (!this.inWait) {
        this.scheduleInactivityCheck();
      }
    });
    this.disposables.push(editorChangeListener);

    // ── Start the main inactivity polling loop ──
    this.scheduleInactivityCheck();

    context.subscriptions.push({
      dispose: () => {
        this.disposed = true;
        for (const d of this.disposables.splice(0)) d.dispose();
        if (this.inactivityTimer) {
          clearTimeout(this.inactivityTimer);
          this.inactivityTimer = undefined;
        }
        if (this.burstTimer) {
          clearTimeout(this.burstTimer);
          this.burstTimer = undefined;
        }
      },
    });
  }

  /** Public method to manually trigger a wait from a command */
  triggerManualWait(tool: string): string {
    return this.enterWait(tool, true);
  }

  /** Public method to manually end a wait */
  endManualWait(): void {
    if (this.inWait) {
      this.endWait();
    }
  }

  // ── Private implementation ──

  private trackTerminal(_terminal: vscode.Terminal) {
    // We can't read terminal output directly, but we watch creation/close lifecycle.
  }

  private scheduleInactivityCheck() {
    if (this.disposed) return;
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    // Reset the edit-burst counter on each scheduling cycle — any
    // accumulated edit count from the previous window is stale.
    this.editsDuringWait = 0;

    let threshold = 15_000;
    try {
      threshold = this.getInactivityTimeoutMs();
    } catch {
      // Fallback to default
    }
    this.inactivityTimer = setTimeout(() => {
      this.checkInactivity(threshold);
    }, threshold);
  }

  private checkInactivity(inactivityThresholdMs: number) {
    if (!this.windowFocused) return;
    if (this.inWait) return;

    const idleTime = Date.now() - this.lastEditTime;
    // Must have an active text editor (user is actually coding, not idle browsing)
    const editor = vscode.window.activeTextEditor;

    if (editor && idleTime >= inactivityThresholdMs) {
      // User has stopped typing for the inactivity threshold (default ~15s)
      // while a file editor is open and focused. Editor inactivity is only a
      // WEAK heuristic for AI generation — it is just as consistent with the
      // user reading docs or thinking. It is therefore treated as a shadow
      // (non-monetizable) signal unless corroborated by stronger evidence
      // (ai_generation / task / terminal).
      this.enterWait('inactivity');
    }

    // Re-schedule for the next check cycle
    this.scheduleInactivityCheck();
  }

  private enterWait(tool: string, manual = false): string {
    if (this.disposed) return '';
    if (this.inWait) {
      // Already in a wait — don't stack
      return this.waitStateId;
    }

    // Per-source kill switch (P1.17 / P1.18): never start a wait from a
    // disabled source. Returning the empty id signals "no wait started".
    if (this.isSourceDisabled(tool)) return '';

    // False-positive suppression (P1.18): do not start NEW waits while a
    // suppression window is active. An already-running wait is left alone.
    if (this.isSuppressedNow?.(Date.now())) return '';

    this.inWait = true;
    this.waitStart = Date.now();
    this.waitStateId = generateWaitStateId();
    this.waitTool = tool;

    const adapter = resolveAdapter(tool, this.getDisabledSources());
    const signals = adapter.signals;
    // Generic inactivity is a weak heuristic, not proof of AI generation. A
    // wait whose ONLY signal is inactivity (or whose adapter is flagged
    // shadowOnly) is kept in local shadow mode — excluded from monetization
    // until corroborated by a stronger signal (ai_generation / task / terminal).
    // A MANUALLY reported wait (P1 #12) is shadow-only by design: user
    // self-reports are a diagnostics/feedback channel, never auto-billable.
    const onlyInactivity = signals.length === 1 && signals[0].type === 'inactivity';
    const shadow = manual || adapter.shadowOnly === true || onlyInactivity;
    this.waitShadow = shadow;
    this.waitManual = manual;

    const event: WaitStateEvent = {
      startTime: this.waitStart,
      durationMs: 0, // updated at end
      tool,
      waitStateId: this.waitStateId,
      signals,
      detectorVersion: DETECTOR_VERSION,
      shadow,
      manual,
    };

    // Emit signal for external listeners (extension.ts uses onWaitStateStart)
    this.emitSignal({ type: 'wait_start', event });
    this.notify(event);

    return this.waitStateId;
  }

  /** Whether a signal source is disabled (case-insensitive). */
  private isSourceDisabled(source: string): boolean {
    const normalized = source.toLowerCase();
    return this.getDisabledSources().some((s) => s.toLowerCase() === normalized);
  }

  private endWait() {
    if (!this.inWait) return;

    const durationMs = Date.now() - this.waitStart;
    this.inWait = false;

    // Always emit the wait_end signal. extension.ts calls waitStateStart() on
    // every wait_start, so suppressing wait_end for short (<2s) "flickers" was
    // orphaning a wait_state_start row on the server with no matching end row
    // and no server-computed duration — a steadily-growing analytics gap. The
    // server applies its own WAIT_STATE_DURATION_TOLERANCE_SECONDS /
    // WAIT_STATE_MAX_DURATION_SECONDS validation on the end event, so a
    // legitimately short wait still records cleanly, including duration 0.
    const event: WaitStateEvent = {
      startTime: this.waitStart,
      durationMs,
      tool: this.waitTool || 'vscode',
      waitStateId: this.waitStateId,
      signals: mapToolToSignals(this.waitTool, this.getDisabledSources()),
      detectorVersion: DETECTOR_VERSION,
      shadow: this.waitShadow,
      manual: this.waitManual,
    };

    this.emitSignal({ type: 'wait_end', event });

    this.waitStart = 0;
    this.waitStateId = '';
    this.waitManual = false;
    this.lastEditTime = Date.now();
    // Restart the inactivity polling loop: while a wait was active the loop
    // paused (checkInactivity early-returns without re-scheduling), so
    // without this the detector would never infer another inactivity wait
    // after a task/timer-driven wait ends, even while the user keeps idling.
    this.scheduleInactivityCheck();
  }

  private emitSignal(signal: DetectorSignal) {
    for (const l of this.signalListeners) {
      try {
        l(signal);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn(`[Ateva] Detector signal listener error: ${msg}`);
        /* never let a listener disrupt detector */
      }
    }
  }

  private notify(event: WaitStateEvent) {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);

        console.warn(`[Ateva] Detector listener error: ${msg}`);
        /* never let a listener disrupt detector */
      }
    }
  }
}

/** Edits further apart than this are scattered insertions, not typing. */
const EDIT_BURST_WINDOW_MS = 1_500;

function generateWaitStateId(): string {
  return `ws_${crypto.randomUUID()}`;
}
