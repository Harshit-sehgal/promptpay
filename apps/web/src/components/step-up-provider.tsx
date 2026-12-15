'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import ModalDialog from '@/components/ui/modal-dialog';
import { setStepUpPrompt, STEP_UP_LABELS } from '@/lib/api/step-up';
import { isValidTwoFactorInput, normalizeTwoFactorInput } from '@/lib/two-factor-input';

/**
 * Collects an MFA code when the API demands an action-scoped step-up (A-102).
 *
 * Mount once inside each authenticated shell. It installs a prompt handler that
 * the axios interceptor calls when a request is refused with
 * "Step-up authentication is required for this action"; the code is exchanged
 * for a 5-minute action-scoped token and the original request is retried.
 *
 * Before this existed, the entire payout path (register a payout account,
 * request a payout), API key creation, and GDPR account erasure for both roles
 * were permanently 403 from the UI — the API was correct, nothing ever sent the
 * header.
 */
export function StepUpProvider({ children }: { children: React.ReactNode }) {
  const [action, setAction] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const resolverRef = useRef<((value: string | null) => void) | null>(null);

  const settle = useCallback((value: string | null) => {
    resolverRef.current?.(value);
    resolverRef.current = null;
    setAction(null);
    setCode('');
  }, []);

  useEffect(() => {
    setStepUpPrompt(
      (nextAction: string) =>
        new Promise<string | null>((resolve) => {
          // A second guarded request must never orphan the first request's
          // promise. Cancel the older prompt before replacing it; the caller
          // receives its original 403 and can retry deliberately.
          resolverRef.current?.(null);
          resolverRef.current = resolve;
          setAction(nextAction);
        }),
    );
    return () => {
      // Resolve any in-flight prompt so a pending request cannot hang forever
      // when the shell unmounts (navigation, logout).
      resolverRef.current?.(null);
      resolverRef.current = null;
      setStepUpPrompt(null);
    };
  }, []);

  return (
    <>
      {children}
      <ModalDialog
        open={Boolean(action)}
        onClose={() => settle(null)}
        labelledBy="step-up-title"
        className="max-w-sm"
      >
        {action && (
          <>
            <h2 id="step-up-title" className="text-base font-semibold text-[var(--ink)]">
              Confirm with two-factor authentication
            </h2>
            <p className="mt-1 text-sm leading-6 text-[var(--copy)]">
              Enter a 6-digit authenticator code or one of your backup codes to{' '}
              <strong className="text-[var(--ink)]">
                {STEP_UP_LABELS[action] ?? 'complete this action'}
              </strong>
              .
            </p>
            <input
              autoFocus
              value={code}
              onChange={(e) => setCode(normalizeTwoFactorInput(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isValidTwoFactorInput(code)) settle(code);
              }}
              placeholder="000000 or XXXX-XXXX-XXXX"
              inputMode="text"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={14}
              aria-label="Two-factor authentication code"
              className="mt-4 w-full px-3 py-2 text-center text-lg tracking-[0.3em]"
            />
            <p className="mt-2 text-xs text-[var(--muted)]">
              You can also use a backup code if you cannot reach your authenticator.
            </p>
            <div className="mt-5 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => settle(null)}
                className="dash-btn dash-btn--secondary dash-btn--md"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => settle(code)}
                disabled={!isValidTwoFactorInput(code)}
                className="dash-btn dash-btn--primary dash-btn--md"
              >
                Confirm
              </button>
            </div>
          </>
        )}
      </ModalDialog>
    </>
  );
}
