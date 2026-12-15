import chalk from 'chalk';
import * as fs from 'fs';
import * as path from 'path';

import { WaitAttestationFlow } from '@ateva/shared';

import { runAdFlow } from '../lib/ad-flow';
import { type Ad, ApiClient } from '../lib/api-client';
import { getCredentials } from '../lib/credentials';
import { printSandboxBanner } from '../lib/environment-label';
import { getErrorCode, getErrorMessage, getErrorStatus } from '../lib/errors';
import { canPresentTo } from '../lib/presentation-context';
import { createCliWaitAssertionProvider } from '../lib/wait-attestation-provider';

function renderTerminalAd(ad: Ad): boolean {
  if (!canPresentTo(process.stdout)) return false;
  const label = ad.label?.trim() || 'Sponsored';
  const domain = ad.displayDomain?.trim();
  const lines = [
    chalk.dim(`[${label}] `) + chalk.bold(ad.title) + (domain ? chalk.dim(` (${domain})`) : ''),
    chalk.dim(`  ${ad.message}`),
    ...(ad.ctaText && ad.destinationUrl
      ? [chalk.dim(`  ${ad.ctaText}: ${ad.destinationUrl}`)]
      : []),
  ];
  for (const line of lines) {
    console.log(line);
  }
  return true;
}

interface WaitState {
  startTime: number;
  tool: string;
}

/**
 * Detects a "wait state" marker file (e.g. created by a script that wraps an
 * AI command) and reports it to Ateva. Users can integrate by writing a
 * JSON file before invoking their AI tool:
 *
 *   echo '{"startTime": $(date +%s%3N), "tool": "claude_code"}' > .ateva-wait
 *   claude ...                          # AI tool runs
 *   date +%s%3N > .ateva-wait       # complete
 *   echo '' > .ateva-wait           # clear
 *
 * This CLI command tails the file and reports wait-state events to the API.
 */
export async function runWatch(opts: { once?: boolean; ads?: boolean }) {
  const creds = await getCredentials();
  if (!creds) {
    console.error(chalk.red('Not logged in. Run `ateva auth` first.'));
    process.exit(1);
  }

  const api = new ApiClient(creds);
  const attestationProvider = createCliWaitAssertionProvider();
  const attestation = new WaitAttestationFlow(api);
  // An ad request is suppressed, not just its rendering. Requesting and then
  // discarding still claims an opportunity and consumes the account's hourly
  // exposure budget, so a piped or CI-hosted `ateva watch` would silently burn
  // a developer's real inventory on impressions no one could see.
  const presentable = canPresentTo(process.stdout);
  const serveAds = (opts.ads ?? true) && presentable;
  if ((opts.ads ?? true) && !presentable) {
    console.error(
      chalk.dim('Ateva: ads disabled — stdout is not an interactive terminal (pipe, log, or CI).'),
    );
  }

  const stateFile = path.join(process.cwd(), '.ateva-wait');
  await printSandboxBanner(api);
  console.log(chalk.cyan('Ateva watch') + chalk.dim(` - watching ${stateFile}`));
  console.log(chalk.dim('Press Ctrl+C to stop.'));

  let lastState: WaitState | null = null;
  let activeWaitStateId: string | null = null;
  let activeStartTime: number | null = null;
  let activeImpressionToken: string | null = null;
  let endInFlight: Promise<void> | null = null;

  /** End the current active wait state and reset tracking. Shared by both
   *  the file-empty and ENOENT paths — ensures the wait-end logic lives in
   *  one place rather than being duplicated across try/catch branches. */
  const endActiveWait = async () => {
    if (endInFlight) {
      await endInFlight;
      return;
    }
    if (!activeWaitStateId || activeStartTime === null) return;
    const waitStateId = activeWaitStateId;
    const startTime = activeStartTime;
    const impressionToken = activeImpressionToken;
    activeWaitStateId = null;
    activeStartTime = null;
    activeImpressionToken = null;
    lastState = null;

    endInFlight = (async () => {
      const durationMs = Math.max(0, Date.now() - startTime);
      const durationSeconds = Math.floor(durationMs / 1000);
      console.log(chalk.dim(`[wait-end] ${waitStateId} - ${durationMs}ms (${durationSeconds}s)`));

      try {
        await api.endWaitState({ waitStateId, durationSeconds });
      } catch (err: unknown) {
        console.error(chalk.red(`end wait-state error: ${getErrorMessage(err)}`));
      }

      // The assertion is consumed after the server-recorded end and before
      // qualification, so neither CPM nor CPC can reach a money path without
      // the provider's single-use proof.
      let attestationConsumed = false;
      try {
        await attestation.consume(waitStateId);
        attestationConsumed = true;
      } catch (err: unknown) {
        console.error(chalk.red(`wait attestation error: ${getErrorMessage(err)}`));
      }

      // A-040: Qualify the impression via runAdFlow's logic if the wait state
      // lasted long enough. We preserve the original order (endWaitState first,
      // qualify second) to minimize behavioral changes from the refactoring.
      if (impressionToken && durationMs >= 5000 && attestationConsumed) {
        try {
          await api.recordImpressionQualified({
            impressionToken,
            qualifiedAt: new Date().toISOString(),
            visibleDurationMs: durationMs,
            idempotencyKey: `imp-${impressionToken}`,
          });
        } catch (err: unknown) {
          console.error(chalk.red(`ad qualify error: ${getErrorMessage(err)}`));
        }
      } else if (impressionToken && durationMs >= 5000) {
        console.warn(
          chalk.yellow('Skipping ad qualification: independent wait attestation was not consumed.'),
        );
      }
    })().finally(() => {
      endInFlight = null;
    });

    await endInFlight;
  };

  const poll = async () => {
    try {
      const raw = fs.readFileSync(stateFile, 'utf-8').trim();

      // ── Wait state ended (file removed/emptied) ──
      if (!raw) {
        await endActiveWait();
        return;
      }

      const state = JSON.parse(raw) as WaitState;
      // The marker file is user-written (shell templates, hand-edits). Guard
      // against a malformed payload before trusting its fields in arithmetic
      // and in the signed/idempotency payloads: a non-numeric or negative
      // startTime would yield NaN durations and corrupt the wait-state record
      // server-side, and a non-string tool would flow into signed payloads.
      if (
        typeof state !== 'object' ||
        state === null ||
        typeof state.startTime !== 'number' ||
        !Number.isFinite(state.startTime) ||
        state.startTime <= 0 ||
        typeof state.tool !== 'string' ||
        state.tool.length === 0
      ) {
        console.warn(chalk.yellow(`Ignoring malformed wait-state marker: ${raw}`));
        return;
      }
      if (state.startTime === lastState?.startTime) {
        return;
      }

      if (activeWaitStateId) {
        await endActiveWait();
      }

      const durationMs = Date.now() - state.startTime;
      if (durationMs < 1000) return;

      console.log(chalk.dim(`[wait] ${state.tool} - ${durationMs}ms`));

      // Generate a stable waitStateId for this wait period
      const waitStateId = `cli-${state.startTime}-${state.tool}`;
      // One stable session id shared by the wait-state start and the ad request
      // so the API can correlate them (issue A-064).
      const sessionId = `cli-${waitStateId}`;

      const deviceId = await api.getOrRegisterDevice();
      if (!attestationProvider) {
        console.error(
          chalk.red(
            'No independent attestation provider is configured. Set ATEVA_ATTESTATION_PROVIDER and ATEVA_ATTESTATION_PROVIDER_URL before starting a wait.',
          ),
        );
        return;
      }
      await attestation.begin({
        deviceId,
        sessionId,
        waitStateId,
        provider: attestationProvider,
        userId: creds.userId,
      });

      try {
        // P0.1: CLI marker-file evidence is user-controlled (the user writes the
        // .ateva-wait file manually), NOT independently observed by the CLI.
        // Using 'inferred' means the server's payment eligibility gate (requires
        // ≥2 observed primary types) correctly classifies this as non-billable.
        // A real CLI command wrapper (e.g. `ateva run -- claude ...`) that
        // spawns and supervises the child process can later provide genuine
        // observed evidence.
        await api.reportWaitState({
          deviceId,
          waitStateId,
          toolType: state.tool,
          sessionId,
          evidence: [
            {
              type: 'command_execution',
              sourceType: 'inferred',
              adapterId: 'cli.runner.command',
              timestamp: state.startTime,
              correlationId: sessionId,
            },
            {
              type: 'active_task',
              sourceType: 'inferred',
              adapterId: 'cli.runner.task',
              timestamp: state.startTime + 1,
              correlationId: sessionId,
            },
          ],
          // waitStateId and sessionId are bound by the client before signing,
          // preventing cross-wait replay of signed evidence items.
        });

        // A-040: Serve an ad during the wait state using the tested runAdFlow()
        // helper. Because the total wait-state duration is unknown until the file
        // is removed, runAdFlow handles request + render now; the qualify step
        // happens in endActiveWait() when the total duration is known.
        if (serveAds) {
          try {
            const result = await runAdFlow(api, {
              deviceId,
              sessionId,
              waitStateId,
              toolType: state.tool,
              idempotencyKey: `cli-ad-${waitStateId}`,
              // The wait state is still in progress — we can't know the total
              // duration yet. Pass a short duration so runAdFlow renders the ad
              // but does NOT qualify it yet (qualify only happens when >= 5000ms).
              // The qualify step will run in endActiveWait() with the real total.
              durationMs: 0,
              renderAd: (ad) => renderTerminalAd(ad),
            });
            if (result.served && result.impressionToken) {
              activeImpressionToken = result.impressionToken;
            } else if (result.mode === 'paused' || result.mode === 'telemetry_only') {
              // Mirrors the VS Code extension: never render an ad surface when
              // the platform is fail-closed. Inform the user instead.
              console.log(
                chalk.yellow(
                  result.mode === 'paused'
                    ? 'Ateva rewards are paused by the operator.'
                    : 'Ateva rewards are unavailable (telemetry-only mode).',
                ),
              );
            }
          } catch (err: unknown) {
            console.error(chalk.red(`ad error: ${getErrorMessage(err)}`));
          }
        }

        activeWaitStateId = waitStateId;
        activeStartTime = state.startTime;
        lastState = state;
      } catch (err: unknown) {
        // The attestation session began but the wait never completed — drop
        // the pending nonce so it cannot be consumed against a broken wait,
        // and reset tracking so the next tick retries the marker from scratch.
        attestation.cancel(waitStateId);
        activeWaitStateId = null;
        activeStartTime = null;
        activeImpressionToken = null;
        lastState = null;
        throw err;
      }
    } catch (err: unknown) {
      if (getErrorCode(err) === 'ENOENT') {
        // File disappeared — treat as wait state end
        await endActiveWait();
      } else if (getErrorStatus(err) === 401) {
        // Session is dead (refresh already failed). Spinning the loop would
        // hammer the API with a doomed token every 3s — exit with a clear
        // message instead so the user can re-authenticate.
        console.error(chalk.red('Session expired. Run `ateva auth` to log in again, then retry.'));
        process.exit(1);
      } else {
        console.error(chalk.red(`watch error: ${getErrorMessage(err)}`));
      }
    }
  };

  if (opts.once) {
    await poll();
    return;
  }

  // Guard against overlapping polls: a slow API call must not let the next
  // 3s tick start a second in-flight poll. Skip the tick while the previous
  // one is still running; the guard is reset when it settles.
  let inFlight: Promise<void> | null = null;
  const tick = () => {
    if (inFlight) return;
    inFlight = poll().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  const pollInterval = setInterval(tick, 3000);

  // ── SIGINT/SIGTERM cleanup ──
  // Send the final endWaitState before the process exits so we don't leave
  // dangling wait states on the server when the user presses Ctrl+C. The
  // flush is BOUNDED: a hung API must not leave Ctrl+C hanging forever.
  const handleSignal = async () => {
    clearInterval(pollInterval);
    const timeout = setTimeout(() => {
      console.error(chalk.red('Flush timed out; exiting.'));
      process.exit(1);
    }, 5000);
    timeout.unref();
    try {
      if (inFlight) await inFlight.catch(() => undefined);
      await endActiveWait();
    } finally {
      clearTimeout(timeout);
      process.exit(0);
    }
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
}
