'use client';

import type { AxiosResponse } from 'axios';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { LoadingSpinner } from '@/components';
import { AccountErasure } from '@/components/account-erasure';
import { Notice, PageHeader, Panel, PanelHeader, Pill } from '@/components/dash';
import { GoogleAccountLink } from '@/components/google-account-link';
import { TwoFactorEnrolment } from '@/components/two-factor-enrolment';
import { NumberField } from '@/components/ui/number-field';
import { stringifyApiData } from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';
import { authApi, developerApi } from '@/lib/api/services';
import { useAuth } from '@/lib/auth-context';
import { triggerBlobDownload } from '@/lib/download';
import { formatDate } from '@/lib/format';

import { AD_SERVING } from '@ateva/shared';
import { useToast } from '@ateva/ui';

/**
 * Mirrors the API's own bounds for `maxAdsPerHour`.
 */
const MAX_ADS_PER_HOUR_MIN = AD_SERVING.MAX_ADS_PER_HOUR_MIN;
const MAX_ADS_PER_HOUR_MAX = AD_SERVING.MAX_ADS_PER_HOUR_MAX;

interface DevSettings {
  adsEnabled: boolean;
  quietMode: boolean;
  quietModeStart?: string;
  quietModeEnd?: string;
  maxAdsPerHour: number;
  timezone?: string | null;
  blockedCategories?: string[];
  referralCode?: string;
  email: string;
  displayName?: string;
  githubLinked?: boolean;
  twoFactorEnabled?: boolean;
}

interface DeveloperApiKey {
  id: string;
  keyPrefix: string;
  scopes: string[];
  isActive: boolean;
  lastUsedAt?: string | null;
  createdAt: string;
  expiresAt?: string | null;
}

interface CreateApiKeyResponse extends DeveloperApiKey {
  plainKey: string;
}

interface SelfServiceExportPayload {
  exportMeta?: {
    truncated?: boolean;
  };
}

// A-058: common IANA timezones offered for quiet mode. The browser can detect
// the user's local zone via `Intl.DateTimeFormat().resolvedOptions().timeZone`
// and surface it; if it isn't in the curated list below we prepend it.
const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'America/Mexico_City',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Moscow',
  'Africa/Lagos',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Karachi',
  'Asia/Dhaka',
  'Asia/Bangkok',
  'Asia/Singapore',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Australia/Melbourne',
  'Pacific/Auckland',
];

// The browser-detected local timezone, surfaced as a UX hint so the user can
// pick the same zone as their IDE clock. Safe to compute once at module load.
const detectedTimezone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
  } catch {
    return 'unknown';
  }
})();

// A-058: returns the union of the curated common timezones and the browser-
// detected one (so a user whose local tz isn't in the common list still sees
// it as a selectable option). Duplicates are removed.
function buildTimezoneOptions(common: string[], current?: string): Set<string> {
  const set = new Set(common);
  if (detectedTimezone && detectedTimezone !== 'unknown') set.add(detectedTimezone);
  if (current && current !== 'UTC') set.add(current);
  // 'UTC' is offered as the "default" labelled option, not in the list.
  set.delete('UTC');
  return set;
}

function parseBlockedCategories(raw: string): string[] {
  return raw
    .split(',')
    .map((s) =>
      s
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, ''),
    )
    .filter(Boolean);
}

export default function DevSettingsPage() {
  const { user, isAuthenticated, refreshUser } = useAuth();
  const [settings, setSettings] = useState<DevSettings | null>(null);
  const [apiKeys, setApiKeys] = useState<DeveloperApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [newApiKey, setNewApiKey] = useState<string | null>(null);
  const [apiKeyBusy, setApiKeyBusy] = useState(false);
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [copiedApiKey, setCopiedApiKey] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [emailVerified, setEmailVerified] = useState<boolean>(!!user?.emailVerified);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const toast = useToast();

  // Editable copies
  const [adsEnabled, setAdsEnabled] = useState(false);
  const [quietMode, setQuietMode] = useState(false);
  const [quietModeStart, setQuietModeStart] = useState('22:00');
  const [quietModeEnd, setQuietModeEnd] = useState('08:00');
  const [maxAdsPerHour, setMaxAdsPerHour] = useState(6);
  const [timezone, setTimezone] = useState<string>(''); // '' = UTC unset / server default
  const [blockedCategories, setBlockedCategories] = useState<string[]>([]);
  const [blockedCategoriesInput, setBlockedCategoriesInput] = useState('');

  // 2FA state
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);

  const fetchSettings = () => {
    setLoading(true);
    Promise.all([
      developerApi.getSettings() as Promise<AxiosResponse<DevSettings>>,
      developerApi.listApiKeys() as Promise<AxiosResponse<DeveloperApiKey[]>>,
    ])
      .then(([settingsRes, apiKeysRes]) => {
        const s = settingsRes.data;
        setSettings(s);
        setApiKeys(apiKeysRes.data || []);
        setAdsEnabled(s.adsEnabled ?? false);
        setQuietMode(s.quietMode ?? false);
        setQuietModeStart(s.quietModeStart ?? '22:00');
        setQuietModeEnd(s.quietModeEnd ?? '08:00');
        setMaxAdsPerHour(s.maxAdsPerHour ?? 6);
        setTimezone(s.timezone ?? '');
        const categories = s.blockedCategories ?? [];
        setBlockedCategories(categories);
        setBlockedCategoriesInput(categories.join(', '));
        setTwoFactorEnabled(s.twoFactorEnabled ?? false);
      })
      .catch((err: unknown) => setError(getErrorMessage(err, 'Failed to load settings')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchSettings();
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  // Keep the local email-verified flag in sync with the authenticated user.
  useEffect(() => {
    if (isAuthenticated) setEmailVerified(!!user?.emailVerified);
  }, [isAuthenticated, user?.emailVerified]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSuccess(false);
    setError(null);
    try {
      await developerApi.updateSettings({
        adsEnabled,
        quietMode,
        quietModeStart,
        quietModeEnd,
        maxAdsPerHour,
        timezone,
        blockedCategories: parseBlockedCategories(blockedCategoriesInput),
      });
      setSuccess(true);
      toast.success('Settings saved successfully.');
      fetchSettings();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to save settings'));
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setExportBusy(true);
    setError(null);
    try {
      const res = await developerApi.exportData();
      const exportData = res.data as SelfServiceExportPayload;
      const blob = new Blob([stringifyApiData(exportData, 2)], { type: 'application/json' });
      triggerBlobDownload(blob, 'ateva-export.json');
      if (exportData.exportMeta?.truncated) {
        toast.info('Export downloaded. Some long activity sections were shortened.');
      } else {
        toast.success('Export downloaded.');
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Export failed'));
    } finally {
      setExportBusy(false);
    }
  };

  const handleCreateApiKey = async () => {
    setApiKeyBusy(true);
    setApiKeyError(null);
    setNewApiKey(null);

    try {
      const res = (await developerApi.createLedgerApiKey()) as AxiosResponse<CreateApiKeyResponse>;
      setNewApiKey(res.data.plainKey);
      const keysRes = (await developerApi.listApiKeys()) as AxiosResponse<DeveloperApiKey[]>;
      setApiKeys(keysRes.data || []);
    } catch (err: unknown) {
      setApiKeyError(getErrorMessage(err, 'Failed to create API key'));
    } finally {
      setApiKeyBusy(false);
    }
  };

  const handleRevokeApiKey = async (id: string) => {
    setApiKeyBusy(true);
    setApiKeyError(null);

    try {
      await developerApi.revokeApiKey(id);
      const keysRes = (await developerApi.listApiKeys()) as AxiosResponse<DeveloperApiKey[]>;
      setApiKeys(keysRes.data || []);
    } catch (err: unknown) {
      setApiKeyError(getErrorMessage(err, 'Failed to revoke API key'));
    } finally {
      setApiKeyBusy(false);
    }
  };

  const copyNewApiKey = async () => {
    if (!newApiKey) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(newApiKey);
      setCopiedApiKey(true);
      toast.success('API key copied to clipboard');
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopiedApiKey(false), 2000);
    } catch {
      toast.error('Copy failed. Select the API key and copy it manually.');
    }
  };

  // A-015: self-service email verification request / resend. Payouts are
  // blocked until the email is verified, so developers must be able to trigger
  // the verification email themselves.
  const handleRequestVerification = async () => {
    setVerifyBusy(true);
    setVerifyMsg(null);
    try {
      await authApi.requestEmailVerification();
      setVerifyMsg('Verification email sent. Check your inbox to confirm.');
      toast.success('Verification email sent.');
    } catch (err: unknown) {
      setVerifyMsg(getErrorMessage(err, 'Could not send verification email.'));
    } finally {
      setVerifyBusy(false);
    }
  };

  // Apple's switch: a white knob on a tinted track when on, a grey one when off.
  const switchClass = (on: boolean) =>
    `relative inline-flex h-[30px] w-[50px] shrink-0 items-center rounded-full transition-colors duration-200 motion-reduce:transition-none ${
      on ? 'bg-[var(--focal)]' : 'bg-[color-mix(in_srgb,var(--ink)_16%,var(--solid))]'
    }`;
  const thumbClass = (on: boolean) =>
    `absolute top-[2px] h-[26px] w-[26px] rounded-full bg-white shadow-[0_2px_4px_rgb(0_0_0/0.2)] transition-[left] duration-200 motion-reduce:transition-none ${
      on ? 'left-[22px]' : 'left-[2px]'
    }`;
  const fieldLabel = 'mb-1.5 block text-sm font-medium';

  return (
    <>
      <PageHeader title="Settings" />

      {loading && (
        <div className="flex justify-center py-12">
          <LoadingSpinner />
        </div>
      )}

      {error && (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      )}

      {success && <Notice tone="ok">Settings saved successfully.</Notice>}

      {settings && (
        <div className="grid gap-5">
          {/* Ad preferences */}
          <form onSubmit={handleSave}>
            <Panel label="Ad preferences">
              <PanelHeader title="Ad preferences" />
              <div className="space-y-6">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-semibold text-[var(--ink)]">
                      Show ads while waiting
                    </p>
                    <p className="mt-0.5 text-sm text-[var(--copy)]">
                      A labelled sponsored card appears while your agent works.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={adsEnabled}
                      aria-label="Show ads while waiting"
                      onClick={() => setAdsEnabled(!adsEnabled)}
                      className={switchClass(adsEnabled)}
                    >
                      <span className={thumbClass(adsEnabled)} />
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-semibold text-[var(--ink)]">Quiet mode</p>
                    <p className="mt-0.5 text-sm text-[var(--copy)]">
                      No ads during the hours you choose.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={quietMode}
                      aria-label="Quiet mode"
                      onClick={() => setQuietMode(!quietMode)}
                      className={switchClass(quietMode)}
                    >
                      <span className={thumbClass(quietMode)} />
                    </button>
                  </div>
                </div>

                {quietMode && (
                  <>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="quiet-start" className={fieldLabel}>
                          Quiet start
                        </label>
                        <input
                          id="quiet-start"
                          type="time"
                          value={quietModeStart}
                          onChange={(e) => setQuietModeStart(e.target.value)}
                          className="w-full px-4 py-3"
                        />
                      </div>
                      <div>
                        <label htmlFor="quiet-end" className={fieldLabel}>
                          Quiet end
                        </label>
                        <input
                          id="quiet-end"
                          type="time"
                          value={quietModeEnd}
                          onChange={(e) => setQuietModeEnd(e.target.value)}
                          className="w-full px-4 py-3"
                        />
                      </div>
                    </div>
                    {/* A-058: quiet mode is evaluated in the developer's selected
                      timezone. Without a timezone we fall back to UTC, which is
                      rarely the developer's local wall-clock. */}
                    <div>
                      <label htmlFor="quiet-timezone" className={fieldLabel}>
                        Timezone
                      </label>
                      <select
                        id="quiet-timezone"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="w-full px-4 py-3"
                      >
                        <option value="">UTC (default)</option>
                        {[...buildTimezoneOptions(COMMON_TIMEZONES, timezone)].map((tz) => (
                          <option key={tz} value={tz}>
                            {tz}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-sm text-[var(--copy)]">
                        Your quiet hours are evaluated in this timezone. Detected:{' '}
                        {detectedTimezone}
                      </p>
                    </div>
                  </>
                )}

                {/*
                  A typed field rather than a slider: this is a number the
                  developer already has in mind ("no more than four an hour"),
                  and a slider makes stating a known value a guessing game while
                  hiding what the permitted range even is.

                  Bounds mirror the API's own validation (`developer.dto.ts`:
                  @Min(1) @Max(12)). Anything outside is corrected on blur and
                  the range is stated in the hint rather than discovered by
                  dragging.
                */}
                <div>
                  <NumberField
                    boxClassName="max-w-[160px]"
                    label="Max ads per hour"
                    value={maxAdsPerHour}
                    min={MAX_ADS_PER_HOUR_MIN}
                    max={MAX_ADS_PER_HOUR_MAX}
                    suffix="/ hr"
                    hint={`How many sponsored cards can appear in an hour, from ${MAX_ADS_PER_HOUR_MIN} to ${MAX_ADS_PER_HOUR_MAX}.`}
                    onCommit={setMaxAdsPerHour}
                  />
                </div>

                {/* A-057: blocked category preferences persisted server-side */}
                <div>
                  <label htmlFor="blocked-categories" className={fieldLabel}>
                    Blocked categories
                  </label>
                  <p className="mb-2 text-sm text-[var(--copy)]">
                    Separate categories with commas, for example gambling, crypto. Ads in these
                    categories are never shown, in the extension or the CLI.
                  </p>
                  <input
                    id="blocked-categories"
                    type="text"
                    placeholder="gambling, crypto"
                    value={blockedCategoriesInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setBlockedCategoriesInput(raw);
                      setBlockedCategories(parseBlockedCategories(raw));
                    }}
                    className="w-full px-4 py-3"
                  />
                  {blockedCategories.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {blockedCategories.map((slug) => (
                        <Pill key={slug}>{slug}</Pill>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={saving}
                    className="dash-btn dash-btn--primary dash-btn--md"
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </Panel>
          </form>

          {/* Account info */}
          <Panel label="Account">
            <PanelHeader title="Account" />
            <dl className="divide-y divide-[var(--hair)] border-t border-[var(--hair)]">
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-sm text-[var(--copy)]">Email</dt>
                <dd className="text-sm font-medium text-[var(--ink)]">{settings.email}</dd>
              </div>
              <div className="py-3">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-sm text-[var(--copy)]">Email verification</dt>
                  <dd className="flex flex-wrap items-center justify-end gap-3">
                    {emailVerified ? (
                      <Pill tone="ok">Verified</Pill>
                    ) : (
                      <>
                        <Pill tone="warn">Not verified</Pill>
                        <button
                          type="button"
                          onClick={handleRequestVerification}
                          disabled={verifyBusy}
                          className="dash-btn dash-btn--secondary dash-btn--sm"
                        >
                          {verifyBusy ? 'Sending…' : 'Resend verification email'}
                        </button>
                      </>
                    )}
                  </dd>
                </div>
                {verifyMsg && (
                  <p className="mt-2 text-right text-sm text-[var(--copy)]">{verifyMsg}</p>
                )}
              </div>
              {settings.displayName && (
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-sm text-[var(--copy)]">Name</dt>
                  <dd className="text-sm font-medium text-[var(--ink)]">{settings.displayName}</dd>
                </div>
              )}
              {settings.referralCode && (
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-sm text-[var(--copy)]">Referral code</dt>
                  <dd className="dash-code text-sm tracking-wider text-[var(--ink)]">
                    {settings.referralCode}
                  </dd>
                </div>
              )}
              {settings.githubLinked && (
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-sm text-[var(--copy)]">GitHub</dt>
                  <dd className="text-sm text-[var(--ink)]">
                    <Pill tone="ok">Linked</Pill>
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-4 py-3">
                <dt>
                  <span className="block text-sm text-[var(--copy)]">Your data</span>
                  <span className="mt-0.5 block text-sm text-[var(--copy)]">
                    A JSON copy of your recent account data. Long activity sections are shortened.
                    For a complete export, contact support.
                  </span>
                </dt>
                <dd>
                  <button
                    type="button"
                    onClick={handleExport}
                    disabled={exportBusy}
                    className="dash-btn dash-btn--secondary dash-btn--md"
                  >
                    {exportBusy ? 'Preparing…' : 'Export my data'}
                  </button>
                </dd>
              </div>
            </dl>
          </Panel>

          <GoogleAccountLink initiallyLinked={user?.googleVerified === true} />

          {/* Shared account security: all roles use the same API-accurate flow. */}
          <TwoFactorEnrolment
            initialEnabled={twoFactorEnabled}
            hasPassword={user?.hasPassword === true}
            accountEmail={user?.email ?? settings.email}
            onChange={(nextEnabled) => {
              setTwoFactorEnabled(nextEnabled);
              void refreshUser().catch(() => {
                // The mutation succeeded; the profile can recover on navigation.
              });
            }}
          />

          {/* API keys */}
          <Panel label="API keys">
            <PanelHeader
              title="API keys"
              action={
                <button
                  type="button"
                  onClick={handleCreateApiKey}
                  disabled={apiKeyBusy}
                  className="dash-btn dash-btn--primary dash-btn--sm"
                >
                  {apiKeyBusy ? 'Working…' : 'Create key'}
                </button>
              }
            />
            <div className="space-y-3">
              <p className="text-sm text-[var(--copy)]">
                Manage read-only ledger keys for reporting integrations. Extension and CLI sign-in
                still use your user session.
              </p>

              {apiKeyError && (
                <div>
                  <Notice tone="bad">{apiKeyError}</Notice>
                </div>
              )}

              {newApiKey && (
                <div>
                  <Notice tone="ok" title="New API key">
                    <div className="mt-2 flex items-center gap-2">
                      <code className="min-w-0 flex-1 rounded-md border border-[var(--hair)] bg-[var(--page)] px-3 py-2 text-xs break-all text-[var(--ink)]">
                        {newApiKey}
                      </code>
                      <button
                        type="button"
                        onClick={copyNewApiKey}
                        className="dash-btn dash-btn--primary dash-btn--sm"
                      >
                        {copiedApiKey ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </Notice>
                </div>
              )}

              {apiKeys.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">No API keys yet.</p>
              ) : (
                <div
                  className="overflow-x-auto rounded-lg border border-[var(--hair)]"
                  tabIndex={0}
                  role="region"
                  aria-label="API keys table, scrolls horizontally"
                >
                  <table>
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Scopes</th>
                        <th>Created</th>
                        <th>Last used</th>
                        <th className="text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {apiKeys.map((key) => (
                        <tr key={key.id}>
                          <td className="dash-code text-[var(--ink)]">{key.keyPrefix}…</td>
                          <td>{key.scopes.join(', ')}</td>
                          <td>{formatDate(key.createdAt)}</td>
                          <td>{key.lastUsedAt ? formatDate(key.lastUsedAt) : 'Never'}</td>
                          <td className="text-right">
                            {key.isActive ? (
                              <button
                                type="button"
                                onClick={() => handleRevokeApiKey(key.id)}
                                disabled={apiKeyBusy}
                                className="dash-btn dash-btn--danger dash-btn--sm"
                              >
                                Revoke
                              </button>
                            ) : (
                              <span className="text-xs text-[var(--muted)]">Revoked</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-sm text-[var(--copy)]">
                Ledger keys can read earnings and payout ledger data with the
                <code className="mx-1 rounded bg-[var(--page)] px-1 py-0.5 text-xs">x-api-key</code>
                header. They cannot register extension devices, change settings, export data, delete
                your account, or request payouts.
              </p>
            </div>
          </Panel>

          <AccountErasure
            role="developer"
            hasPassword={user?.hasPassword === true}
            twoFactorEnabled={twoFactorEnabled}
            accountEmail={user?.email ?? settings.email}
          />
        </div>
      )}
    </>
  );
}
