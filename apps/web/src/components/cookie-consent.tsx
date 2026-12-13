'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api/client';
import { useAuth } from '@/lib/auth-context';
import { disableClientMonitoring, enableClientMonitoring } from '@/lib/client-monitoring';
import { readStoredCookieConsent, writeStoredCookieConsent } from '@/lib/consent-preferences';
import { getRequiredConsentVersions } from '@/lib/consent-versions';

import { useToast } from '@ateva/ui';

const VISITOR_ID_KEY = 'wl_visitor_id';
const OPEN_EVENT = 'wl:open-cookie-settings';
const SESSION_DECLINE_KEY = 'wl_cookie_declined_session';

type Choice = 'accepted' | 'declined';

/**
 * Returns a stable, per-browser pseudonymous visitor id used to anchor
 * logged-out (anonymous) server-side consent (A-009). The raw id never leaves
 * the browser beyond this hashed value; the API only stores its sha256.
 */
let memoryVisitorId = '';

function getVisitorId(): string {
  if (typeof window === 'undefined') return '';
  try {
    let id = window.localStorage.getItem(VISITOR_ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      window.localStorage.setItem(VISITOR_ID_KEY, id);
    }
    return id;
  } catch {
    if (!memoryVisitorId) memoryVisitorId = crypto.randomUUID();
    return memoryVisitorId;
  }
}

/**
 * A decline made while the policy version could not be loaded. Declining turns
 * nothing on, so it can close the banner without a version to record, but only
 * for this browser session: the versioned choice is asked for again once the
 * version loads on a later visit.
 */
function declinedThisSession(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_DECLINE_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberSessionDecline() {
  try {
    window.sessionStorage.setItem(SESSION_DECLINE_KEY, '1');
  } catch {
    // Storage blocked: the banner closes for this page only.
  }
}

export default function CookieConsent() {
  const { isAuthenticated } = useAuth();
  const [visible, setVisible] = useState(false);
  const [marketingVersion, setMarketingVersion] = useState<string | null>(null);
  const [versionLoading, setVersionLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const { success } = useToast();

  const loadRequiredVersion = useCallback(async () => {
    setVersionLoading(true);
    setSyncError(null);
    // Resolve the server-required marketing_cookies version so the recorded
    // consent matches the current policy version (rather than a hard-coded
    // constant that drifts from the backend).
    try {
      const versions = await getRequiredConsentVersions();
      const version = versions?.marketing_cookies;
      if (!version) throw new Error('Missing marketing cookie consent version');
      setMarketingVersion(version);
      const stored = readStoredCookieConsent();
      // A decline made while the version loaded still stands for this session.
      setVisible(stored?.version !== version && !declinedThisSession());
    } catch {
      setMarketingVersion(null);
      setSyncError('Analytics can’t be turned on right now, so only essential cookies are in use.');
      setVisible(!declinedThisSession());
    } finally {
      setVersionLoading(false);
    }
  }, []);

  useEffect(() => {
    const reopen = () => setVisible(true);
    window.addEventListener(OPEN_EVENT, reopen);

    void loadRequiredVersion();

    return () => window.removeEventListener(OPEN_EVENT, reopen);
  }, [loadRequiredVersion]);

  const persist = (choice: Choice) => {
    if (!marketingVersion) return;
    writeStoredCookieConsent(choice, marketingVersion);
    // Apply the choice to optional telemetry now, not on the next page load:
    // declining must stop Session Replay in this session, not the next one.
    if (choice === 'accepted') enableClientMonitoring(marketingVersion);
    else disableClientMonitoring();
    setVisible(false);
  };

  const recordConsent = async (granted: boolean) => {
    if (!marketingVersion) {
      throw new Error('Missing required marketing cookie consent version');
    }
    await api.post('/consent', {
      purpose: 'marketing_cookies',
      version: marketingVersion,
      granted,
      metadata: { method: 'cookie_banner' },
    });
  };

  // Privacy-minimized server-side record for LOGGED-OUT visitors (A-009). The
  // raw visitor id stays in localStorage; the API stores only its sha256 hash.
  // Non-fatal: a failure must never block the user from dismissing the banner,
  // so the local persistence below remains the source of truth for the UI.
  const recordAnonymousConsent = async (granted: boolean) => {
    if (!marketingVersion) return;
    try {
      await api.post('/consent/anonymous', {
        visitorId: getVisitorId(),
        purpose: 'marketing_cookies',
        policyVersion: marketingVersion,
        granted,
      });
    } catch {
      // Keep the existing browser-local preference even if the server write fails.
    }
  };

  const choose = async (choice: Choice) => {
    setSyncError(null);
    if (!marketingVersion) {
      if (choice === 'declined') {
        disableClientMonitoring();
        rememberSessionDecline();
        // Withdraw an earlier acceptance too. Keeping its version means the
        // banner asks again only if the policy version has since changed.
        const prior = readStoredCookieConsent();
        if (prior?.choice === 'accepted') writeStoredCookieConsent('declined', prior.version);
        setVisible(false);
        return;
      }
      setSyncError('Cookie preferences are temporarily unavailable. Please try again.');
      return;
    }
    if (isAuthenticated) {
      try {
        await recordConsent(choice === 'accepted');
      } catch {
        setSyncError('Could not save cookie preferences to your account. Please try again.');
        return;
      }
    } else {
      await recordAnonymousConsent(choice === 'accepted');
    }
    persist(choice);
    success('Cookie preferences saved');
  };

  const accept = () => void choose('accepted');

  const decline = () => void choose('declined');

  if (!visible) return null;

  const versionUnavailable = !marketingVersion && !versionLoading;

  return (
    <div
      role="dialog"
      aria-label="Cookie consent"
      className="fixed bottom-0 inset-x-0 z-50 px-4 pb-4 sm:px-6 sm:pb-6"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-4 rounded-[24px] border border-surface-200/80 bg-white p-5 shadow-[0_20px_60px_-28px_rgba(23,25,28,0.35)] motion-reduce:shadow-none sm:flex-row sm:items-center">
        <div className="flex-1 sm:min-w-[18rem]">
          <p className="text-surface-700 text-[13px] leading-relaxed">
            We use essential cookies to keep you signed in and optional analytics cookies to improve
            Ateva. See our{' '}
            <Link
              href="/privacy"
              className="text-brand-700 hover:text-brand-800 font-medium underline underline-offset-2 focus-visible:rounded-sm"
            >
              privacy policy
            </Link>{' '}
            for details.
          </p>
          {versionLoading && (
            <p className="mt-1.5 text-surface-500 text-[12px]">Loading preferences…</p>
          )}
          {syncError && !versionLoading && (
            <p className="mt-1.5 text-surface-500 text-[12px] leading-relaxed" role="status">
              {syncError}
              {!marketingVersion && (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={() => void loadRequiredVersion()}
                    className="font-medium text-surface-700 underline underline-offset-2 hover:text-surface-900"
                  >
                    Retry
                  </button>
                </>
              )}
            </p>
          )}
        </div>
        <div className="cookie-consent-actions flex items-center gap-2 shrink-0">
          {versionUnavailable ? (
            // Without the policy version there is nothing to accept: offer the
            // one choice that works, which turns nothing on.
            <button
              type="button"
              onClick={decline}
              className="rounded-full bg-[var(--happy-accent)] px-5 py-2.5 text-[13px] font-medium text-[var(--on-happy-accent)] transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2"
            >
              Continue with essential cookies
            </button>
          ) : (
            <>
              {/* Declining enables nothing, so it works even while the version loads. */}
              <button
                type="button"
                onClick={decline}
                className="rounded-full px-4 py-2.5 text-[13px] font-medium text-surface-700 transition-colors hover:bg-surface-100 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={accept}
                disabled={!marketingVersion || versionLoading}
                className="rounded-full bg-[var(--happy-accent)] px-5 py-2.5 text-[13px] font-medium text-[var(--on-happy-accent)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2"
              >
                Accept
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function openCookieSettings() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_EVENT));
}
