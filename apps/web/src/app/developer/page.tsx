'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { LoadingSpinner } from '@/components';
import {
  ActionLink,
  Notice,
  PageHeader,
  Panel,
  PanelHeader,
  Pill,
  Stat,
  type Tone,
} from '@/components/dash';
import { DeveloperGetStarted } from '@/components/developer-get-started';
import { earningsAreLive, useWaitLaunchMode } from '@/components/launch-mode-banner';
import SandboxCreditPanel from '@/components/sandbox-credit-panel';
import { getErrorMessage } from '@/lib/api/errors';
import { developerApi, referralApi } from '@/lib/api/services';
import { formatCurrencyBreakdown } from '@/lib/format';

import { payoutMinimumMinor } from '@ateva/shared';

interface DashboardData {
  estimatedEarnings: bigint;
  confirmedEarnings: bigint;
  pendingEarnings: bigint;
  heldEarnings: bigint;
  reversedEarnings: bigint;
  recoveryDebtMinor: bigint;
  availableForPayoutMinor: bigint;
  lifetimeEarnings: bigint;
  estimatedEarningsByCurrency?: Record<string, bigint | number>;
  confirmedEarningsByCurrency?: Record<string, bigint | number>;
  pendingEarningsByCurrency?: Record<string, bigint | number>;
  heldEarningsByCurrency?: Record<string, bigint | number>;
  reversedEarningsByCurrency?: Record<string, bigint | number>;
  recoveryDebtByCurrency?: Record<string, bigint | number>;
  availableForPayoutByCurrency?: Record<string, bigint | number>;
  lifetimeEarningsByCurrency?: Record<string, bigint | number>;
  trustLevel: string;
  trustScore: number;
  payoutHoldStatus: {
    isHeld: boolean;
    reason?: string;
  };
  settings: {
    adsEnabled: boolean;
    quietMode: boolean;
    quietModeStart?: string | null;
    quietModeEnd?: string | null;
    maxAdsPerHour: number;
  };
}

interface ReferralSummary {
  referralCode: string | null;
  referralCount: number;
  referralLink: string | null;
  rewardsEarnedMinor: bigint;
  rewardsEarnedByCurrency?: Record<string, bigint | number>;
}

interface StatItem {
  label: string;
  value: string;
  detail: string;
  chip?: boolean;
}

function trustConfig(level: string): { label: string; tone: Tone } {
  switch (level) {
    case 'high_trust':
      return { label: 'High trust', tone: 'ok' };
    case 'normal':
      return { label: 'Normal trust', tone: 'neutral' };
    case 'low_trust':
      return { label: 'Low trust', tone: 'warn' };
    case 'restricted':
      return { label: 'Restricted', tone: 'bad' };
    case 'banned':
      return { label: 'Banned', tone: 'bad' };
    default:
      return { label: 'New account', tone: 'neutral' };
  }
}

function moneyBreakdown(
  byCurrency: Record<string, bigint | number> | undefined,
  legacyUsd: bigint,
): string {
  return formatCurrencyBreakdown(byCurrency ?? { USD: legacyUsd });
}

function hasThresholdAmount(
  byCurrency: Record<string, bigint | number> | undefined,
  legacyUsd: bigint,
  thresholdMinor?: bigint,
): boolean {
  return Object.entries(byCurrency ?? { USD: legacyUsd }).some(
    ([currency, amountMinor]) =>
      BigInt(amountMinor) >= (thresholdMinor ?? payoutMinimumMinor(currency)),
  );
}

export default function DeveloperDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [referral, setReferral] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { mode: launchMode } = useWaitLaunchMode();
  const earningsLive = earningsAreLive(launchMode);

  const loadDashboard = async () => {
    setLoading(true);
    setError(null);
    try {
      const dashboardRes = await developerApi.getDashboard();
      setData(dashboardRes.data);
      try {
        const referralRes = await referralApi.getInfo();
        setReferral(referralRes.data);
      } catch {
        // Referral information is supplemental; it should not hide the core dashboard.
        setReferral(null);
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to load dashboard'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const trust = data ? trustConfig(data.trustLevel) : trustConfig('new');

  const stats = useMemo<StatItem[]>(() => {
    if (!data) return [];

    return [
      {
        label: 'Available balance',
        value: moneyBreakdown(data.availableForPayoutByCurrency, data.availableForPayoutMinor),
        detail: 'Minimum payout applies per currency',
        chip: true,
      },
      {
        label: 'Lifetime',
        value: moneyBreakdown(data.lifetimeEarningsByCurrency, data.lifetimeEarnings),
        detail: 'All credited earnings',
      },
    ];
  }, [data]);

  const copyReferral = () => {
    if (!referral?.referralLink || !navigator.clipboard?.writeText) return;

    void navigator.clipboard
      .writeText(referral.referralLink)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  return (
    <>
      <PageHeader title="Overview" />

      {/* A-090: activation path. Self-hides once a client has connected, so it
          guides a new developer without becoming permanent furniture. */}
      <DeveloperGetStarted />

      {loading && (
        <div className="flex items-center justify-center">
          <LoadingSpinner />
        </div>
      )}

      {error && (
        <Notice
          tone="bad"
          role="alert"
          title="The dashboard could not load"
          actions={
            <>
              <button
                type="button"
                onClick={() => void loadDashboard()}
                className="dash-btn dash-btn--secondary dash-btn--sm"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => setError(null)}
                className="dash-btn dash-btn--ghost dash-btn--sm"
              >
                Dismiss
              </button>
            </>
          }
        >
          {error}
        </Notice>
      )}

      {data && (
        <>
          <SandboxCreditPanel />

          <div className="dash-grid dash-grid--2">
            {stats.map(({ label, value, detail, chip }) => (
              <Panel key={label} label={label}>
                <Stat label={label} value={value} detail={detail} chip={chip} />
              </Panel>
            ))}
          </div>

          {(data.payoutHoldStatus.isHeld ||
            (earningsLive &&
              hasThresholdAmount(
                data.availableForPayoutByCurrency,
                data.availableForPayoutMinor,
              ))) && (
            <div className="flex flex-wrap items-center gap-2">
              {data.payoutHoldStatus.isHeld && (
                <ActionLink href="/developer/trust">Improve trust</ActionLink>
              )}
              {earningsLive &&
                hasThresholdAmount(
                  data.availableForPayoutByCurrency,
                  data.availableForPayoutMinor,
                ) && (
                  <ActionLink href="/developer/payouts" variant="primary">
                    Request payout
                  </ActionLink>
                )}
            </div>
          )}

          <div className="dash-grid dash-grid--wide-left">
            <Panel label="Earnings breakdown" flush className="self-start">
              <PanelHeader
                title="Earnings breakdown"
                action={
                  <ActionLink href="/developer/earnings" variant="text">
                    View history
                  </ActionLink>
                }
              />
              <div className="dash-rows">
                {[
                  {
                    label: 'Estimated',
                    value: moneyBreakdown(data.estimatedEarningsByCurrency, data.estimatedEarnings),
                    detail: 'Recorded but not confirmed',
                  },
                  {
                    label: 'Pending',
                    value: moneyBreakdown(data.pendingEarningsByCurrency, data.pendingEarnings),
                    detail: 'In review or hold window',
                  },
                  {
                    label: 'Confirmed',
                    value: moneyBreakdown(data.confirmedEarningsByCurrency, data.confirmedEarnings),
                    detail: 'Eligible for payout allocation',
                  },
                  {
                    label: 'Held',
                    value: moneyBreakdown(data.heldEarningsByCurrency, data.heldEarnings),
                    detail: 'Temporarily blocked for review',
                  },
                ].map((item) => (
                  <div key={item.label} className="grid grid-cols-[1fr_auto] items-center gap-4">
                    <div>
                      <p className="text-[15px] font-medium text-[var(--ink)]">{item.label}</p>
                      <p className="mt-0.5 text-[13px] text-[var(--muted)]">{item.detail}</p>
                    </div>
                    <p className="dash-mono text-lg text-[var(--ink)]">{item.value}</p>
                  </div>
                ))}
              </div>
            </Panel>

            <Panel label="Trust and payout status" flush className="self-start">
              <PanelHeader title="Trust and payouts" />
              <div className="dash-rows">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-[15px] font-medium text-[var(--ink)]">Trust score</p>
                  <p className="text-sm text-[var(--muted)]">
                    <span className="dash-mono text-lg text-[var(--ink)]">
                      {data.trustScore}/100
                    </span>{' '}
                    {trust.label}
                  </p>
                </div>
                <div>
                  <div className="flex items-center justify-between gap-4">
                    <p className="text-[15px] font-medium text-[var(--ink)]">Payouts</p>
                    <Pill
                      tone={data.payoutHoldStatus.isHeld ? 'warn' : earningsLive ? 'ok' : 'neutral'}
                    >
                      {data.payoutHoldStatus.isHeld
                        ? 'Hold active'
                        : earningsLive
                          ? 'Ready for payouts'
                          : 'Payouts off during beta'}
                    </Pill>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--muted)]">
                    {data.payoutHoldStatus.reason ||
                      (earningsLive
                        ? 'No payout hold. You can request confirmed earnings once they reach the minimum.'
                        : 'Payouts open when rewards launch.')}
                  </p>
                </div>
              </div>
              <div className="px-[22px] pb-5">
                {hasThresholdAmount(data.recoveryDebtByCurrency, data.recoveryDebtMinor, 1n) && (
                  <p className="mt-4 text-sm text-[var(--copy)]">
                    {`Recovery debt ${moneyBreakdown(data.recoveryDebtByCurrency, data.recoveryDebtMinor)}`}
                  </p>
                )}
                <div className="mt-5 grid justify-items-start gap-1">
                  {[
                    { label: 'Trust details', href: '/developer/trust' },
                    { label: 'Ad settings', href: '/developer/settings' },
                    { label: 'Payout methods', href: '/developer/payouts' },
                  ].map((item) => (
                    <ActionLink key={item.href} href={item.href} variant="text">
                      {item.label}
                    </ActionLink>
                  ))}
                </div>
              </div>
            </Panel>
          </div>

          {referral && (
            <Panel label="Referral program" flush>
              <PanelHeader
                title="Referral program"
                action={
                  <ActionLink href="/developer/referral" variant="text">
                    View details
                  </ActionLink>
                }
              />
              <div className="grid gap-0 divide-y divide-[var(--hair)] md:grid-cols-3 md:divide-x md:divide-y-0">
                <div className="px-[22px] py-5">
                  <Stat
                    label="Code"
                    value={
                      referral.referralCode || <span className="text-[var(--muted)]">None yet</span>
                    }
                  />
                </div>
                <div className="px-[22px] py-5">
                  <Stat label="Referrals" value={referral.referralCount} />
                </div>
                <div className="px-[22px] py-5">
                  <Stat
                    label="Rewards"
                    value={moneyBreakdown(
                      referral.rewardsEarnedByCurrency,
                      BigInt(referral.rewardsEarnedMinor),
                    )}
                  />
                </div>
              </div>
              {referral.referralLink && (
                <div className="flex flex-col gap-3 border-t border-[var(--hair)] px-[22px] py-4 md:flex-row md:items-center">
                  <code className="min-w-0 flex-1 rounded-xl border border-[var(--hair)] bg-[var(--page)] px-3 py-2.5 text-sm text-[var(--ink)] break-all">
                    {referral.referralLink}
                  </code>
                  <button
                    type="button"
                    onClick={copyReferral}
                    className="dash-btn dash-btn--primary dash-btn--md"
                  >
                    {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
              )}
            </Panel>
          )}

          <Panel label="If rewards launch" flush>
            <PanelHeader title="If rewards launch" />
            <div className="grid gap-0 divide-y divide-[var(--hair)] md:grid-cols-3 md:divide-x md:divide-y-0">
              {[
                {
                  label: 'Your share',
                  detail:
                    "At launch, the rate is 60% of the qualifying bid for a verified impression. Ateva owes that amount; it is not a claim on the advertiser's payment, which settles to Ateva in full.",
                },
                {
                  label: 'Paid by Ateva',
                  detail:
                    'An advertiser payment settles in full to Ateva. Your compensation is a separate payment through an approved payout provider.',
                },
                {
                  label: 'Verified first',
                  detail:
                    'Only activity that clears the session, visibility, duplicate, budget, and fraud checks can qualify.',
                },
              ].map((item) => (
                <div key={item.label} className="px-[22px] py-5">
                  <p className="text-[15px] font-semibold text-[var(--ink)]">{item.label}</p>
                  <p className="mt-1 text-sm leading-6 text-[var(--copy)]">{item.detail}</p>
                </div>
              ))}
            </div>
          </Panel>
        </>
      )}
    </>
  );
}
