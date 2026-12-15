'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { LegalDocument, LegalHeading } from '@/components/legal-document';
import api from '@/lib/api/client';
import { useAuth } from '@/lib/auth-context';
import { getRequiredConsentVersions } from '@/lib/consent-versions';
import { readLocal, writeLocal } from '@/lib/safe-storage';

// Decision (A-009): server-side anonymous consent is intentionally NOT
// required for logged-out visitors. A logged-out CCPA opt-out is stored
// device-local only and the copy below says so explicitly. Authenticated
// users additionally record the preference server-side (A-036) via the
// consent ledger so the choice is auditable and honored across devices.
const CCPA_KEY = 'wl_ccpa_opt_out';
const CCPA_PURPOSE = 'ccpa_opt_out';

export default function PrivacyPage() {
  const { isAuthenticated } = useAuth();
  const [ccpaOptOut, setCcpaOptOut] = useState(false);
  const [ccpaVersion, setCcpaVersion] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const loadCurrentCcpaVersion = useCallback(async () => {
    if (ccpaVersion) return ccpaVersion;
    const data = await getRequiredConsentVersions();
    const version = data.privacy_policy ?? data.marketing_cookies;
    if (!version) {
      throw new Error('No current privacy policy version is available');
    }
    setCcpaVersion(version);
    return version;
  }, [ccpaVersion]);

  const loadServerState = useCallback(async () => {
    try {
      const { data } = await api.get(`/consent/${CCPA_PURPOSE}/status`);
      if (typeof data === 'boolean') setCcpaOptOut(data);
    } catch {
      // Fall back to the device-local value.
    }
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setCcpaOptOut(readLocal(CCPA_KEY) === 'true');
    }
    void loadCurrentCcpaVersion().catch(() => {
      // The authenticated toggle path will surface this if the user tries to
      // save before the current policy version can be fetched.
    });
    if (isAuthenticated) void loadServerState();
  }, [isAuthenticated, loadCurrentCcpaVersion, loadServerState]);

  const toggleCcpa = async () => {
    setSyncError(null);
    const next = !ccpaOptOut;

    if (!isAuthenticated) {
      setCcpaOptOut(next);
      writeLocal(CCPA_KEY, String(next));
      return;
    }

    setSyncing(true);
    try {
      const version = await loadCurrentCcpaVersion();
      await api.post('/consent', {
        purpose: CCPA_PURPOSE,
        version,
        granted: next,
      });
      setCcpaOptOut(next);
      writeLocal(CCPA_KEY, String(next));
    } catch {
      setSyncError('Could not save your account-level opt-out. Please try again.');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <LegalDocument title="Privacy policy" lastUpdated="2026-12-15">
      <section className="space-y-4">
        <p>
          Ateva shows one small, clearly labelled sponsored card while your AI coding agent works.
          It is in private beta. Rewards and advertiser billing are disabled while independent
          attestation is completed. We never read your source code or prompts. We collect only the
          data needed to operate the service: your account email, payout details you provide, ad
          interaction events (hashed), and consent records.
        </p>
        <p>
          You can export a copy of your data at any time from your developer dashboard, and you may
          delete your account, which anonymizes your personal information. For details see our{' '}
          <Link
            href="/legal/gdpr-dpa"
            className="text-brand-500 hover:text-brand-600 underline underline-offset-2"
          >
            GDPR data processing agreement
          </Link>
          .
        </p>
      </section>

      <section id="waitlist" className="mt-12 border-t border-surface-200 pt-8">
        <LegalHeading>Waitlist</LegalHeading>
        <div className="space-y-4">
          <p>
            When you join the developer or sponsor waitlist we store your email, which list you
            joined, the company and country you enter, the page or campaign that sent you, whose
            share link you used (if any), and a one-way hash of your IP address used to limit abuse.
            We use them only to manage the waitlist, decide invite order, and email you about beta
            access or advertiser availability. To be removed, ask us through the{' '}
            <Link
              href="/contact"
              className="text-brand-500 hover:text-brand-600 underline underline-offset-2"
            >
              contact page
            </Link>
            .
          </p>
          <p>
            We also count how many times the waitlist form is seen and started each day. These are
            plain daily totals with no cookie, identifier or IP address attached. To count once per
            tab, your browser keeps a marker that it clears when you close the tab.
          </p>
          <p>
            Service providers that process this data for us: Cloudflare hosts this site, runs the
            bot check on the form and measures page visits without cookies; Resend sends our emails.
          </p>
        </div>
      </section>

      <section id="ccpa" className="mt-12 border-t border-surface-200 pt-8">
        <LegalHeading>Your California privacy rights (CCPA)</LegalHeading>
        <p className="text-surface-600 mb-4">
          Under the California Consumer Privacy Act you may opt out of the &ldquo;sale&rdquo; or
          sharing of your personal information. Use the switch below to record your &ldquo;Do Not
          Sell or Share My Personal Information&rdquo; preference on this device.
        </p>
        <div className="flex max-w-md items-center justify-start gap-4">
          <span id="ccpa-label" className="text-surface-700 font-medium">
            Do not sell or share my personal information
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={ccpaOptOut}
            aria-labelledby="ccpa-label"
            onClick={toggleCcpa}
            disabled={syncing}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              ccpaOptOut ? 'bg-brand-500' : 'bg-surface-300'
            } ${syncing ? 'opacity-60 cursor-wait' : ''}`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                ccpaOptOut ? 'translate-x-5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
        <p className="text-surface-500 text-sm mt-3">
          {isAuthenticated
            ? ccpaOptOut
              ? 'Opt-out recorded on your account and this device.'
              : 'You have not opted out.'
            : ccpaOptOut
              ? 'Opt-out recorded on this device.'
              : 'You have not opted out on this device.'}
          {!isAuthenticated && ' This preference is stored locally on this browser only.'}
        </p>
        {syncError && <p className="text-red-600 text-xs mt-2">{syncError}</p>}
      </section>
    </LegalDocument>
  );
}
