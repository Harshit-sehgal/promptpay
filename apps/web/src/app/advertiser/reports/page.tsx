'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoadingSpinner, StatusBadge } from '@/components';
import { Notice, PageHeader, Panel, PanelHeader, Stat } from '@/components/dash';
import { getErrorMessage } from '@/lib/api/errors';
import { advertiserApi } from '@/lib/api/services';
import { triggerBlobDownload } from '@/lib/download';
import { formatCurrency, formatCurrencyBreakdown, formatNumber, formatPercent } from '@/lib/format';

// ── Types ──

interface ReportRow {
  campaignId: string;
  campaignName: string;
  status: string;
  impressions: number;
  clicks: number;
  ctr: number;
  spendMinor: bigint;
  currency: string;
}

interface DailyPoint {
  date: string;
  impressions: number;
  clicks: number;
}

interface ReportsData {
  rows: ReportRow[];
  dailyTrend: DailyPoint[];
  summary: {
    totalImpressions: number;
    totalClicks: number;
    totalSpendMinor: bigint;
    totalSpendByCurrency?: Record<string, bigint>;
    avgCtr: number;
    totalCampaigns: number;
  };
}

// ── Date helpers ──

function formatDateShort(iso: string): string {
  const normalized = iso.includes('T') ? iso : `${iso}T00:00:00`;
  const d = new Date(normalized);
  if (!Number.isFinite(d.getTime())) return 'Unknown date';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function periodPreset(
  days: number,
  reference: Date = new Date(),
): { from: string; to: string } {
  const to = new Date(reference.getFullYear(), reference.getMonth(), reference.getDate());
  const from = new Date(to);
  from.setDate(to.getDate() - (days - 1));
  const ymd = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { from: ymd(from), to: ymd(to) };
}

/** Mirrors REPORT_MAX_RANGE_DAYS in apps/api/src/advertiser/advertiser.constants.ts. */
const MAX_RANGE_DAYS = 366;

const PRESETS = [
  // All presets use calendar-day (date-only) bounds; the backend treats a
  // date-only `to` as inclusive through that calendar day. Labeling matches
  // the actual calendar-day semantics rather than a misleading rolling "Last
  // 24h" window (A-067).
  { key: '1d' as const, label: '1 day', days: 1 },
  { key: '7d' as const, label: '7 days', days: 7 },
  { key: '30d' as const, label: '30 days', days: 30 },
  { key: '90d' as const, label: '90 days', days: 90 },
] as const;

// ── Mini bar chart ──

function MiniBar({
  values,
  maxValue,
  color,
  label,
}: {
  values: number[];
  maxValue: number;
  color: string;
  label: string;
}) {
  const max = Math.max(maxValue, 1);
  return (
    <div role="img" aria-label={label} className="flex h-8 items-end gap-[2px]">
      {values.map((v, i) => (
        <div
          key={i}
          className={`w-[6px] rounded-t-sm transition-all duration-200 motion-reduce:transition-none ${color}`}
          style={{ height: `${(v / max) * 100}%`, minHeight: v > 0 ? '2px' : '0' }}
        />
      ))}
    </div>
  );
}

// ── Component ──

export default function AdvertiserReportsPage() {
  const [data, setData] = useState<ReportsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [period, setPeriod] = useState<'1d' | '7d' | '30d' | '90d' | 'custom'>('7d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [campaignOptions, setCampaignOptions] = useState<Map<string, string>>(new Map());

  // ── Date range ──

  // The API refuses spans over REPORT_MAX_RANGE_DAYS and returns nothing for
  // a reversed range; say which before asking it.
  const customRangeError = useMemo(() => {
    if (period !== 'custom' || !customFrom || !customTo) return null;
    if (customTo < customFrom) return 'The end date is before the start date.';
    const days = (Date.parse(customTo) - Date.parse(customFrom)) / 86_400_000 + 1;
    if (days > MAX_RANGE_DAYS) return `Pick a range of ${MAX_RANGE_DAYS} days or fewer.`;
    return null;
  }, [period, customFrom, customTo]);

  const dateRange = useMemo(() => {
    if (period === 'custom') {
      if (!customFrom || !customTo || customRangeError) return null;
      return { from: customFrom, to: customTo };
    }
    const days = period === '1d' ? 1 : period === '7d' ? 7 : period === '30d' ? 30 : 90;
    return periodPreset(days);
  }, [period, customFrom, customTo, customRangeError]);

  // ── Data fetching ──

  const fetchReportsRequestIdRef = useRef(0);

  // Fetch first, then save: a plain link would save an error response (an
  // expired session, a refused range) as campaign-report.csv. Going through
  // the API client also refreshes an expired session like every other call.
  const handleExportCsv = useCallback(async () => {
    if (!dateRange || exporting) return;
    const params: Record<string, string> = { from: dateRange.from, to: dateRange.to };
    if (campaignFilter) params.campaignId = campaignFilter;
    setError(null);
    setExporting(true);
    try {
      const res = await advertiserApi.exportReportsCsv(params);
      triggerBlobDownload(res.data, 'campaign-report.csv');
    } catch (err: unknown) {
      setError(
        `Could not export the report: ${getErrorMessage(err, 'check your connection and try again.')}`,
      );
    } finally {
      setExporting(false);
    }
  }, [dateRange, campaignFilter, exporting]);

  const fetchReports = useCallback(() => {
    if (!dateRange) {
      if (customRangeError) {
        setData(null);
        setLoading(false);
      }
      return;
    }
    setLoading(true);
    setError(null);

    const params: Record<string, string> = {
      from: dateRange.from,
      to: dateRange.to,
    };
    if (campaignFilter) params.campaignId = campaignFilter;

    // Stale-response guard: rapid filter changes fire overlapping requests;
    // only the newest one may write state, or an old response could
    // overwrite the reports for the currently selected range.
    const requestId = ++fetchReportsRequestIdRef.current;
    advertiserApi
      .getReports(params)
      .then((res: { data: ReportsData }) => {
        if (fetchReportsRequestIdRef.current !== requestId) return;
        setData(res.data);
        // A filtered report lists only the chosen campaign, so remember every
        // campaign seen; otherwise the filter loses its other choices.
        setCampaignOptions((prev) => {
          const names = new Map(prev);
          for (const row of res.data.rows) names.set(row.campaignId, row.campaignName);
          return names;
        });
      })
      .catch((err: unknown) => {
        if (fetchReportsRequestIdRef.current !== requestId) return;
        setError(getErrorMessage(err, 'Failed to load reports'));
      })
      .finally(() => {
        if (fetchReportsRequestIdRef.current === requestId) setLoading(false);
      });
  }, [dateRange, campaignFilter, customRangeError]);

  useEffect(() => {
    fetchReports();
  }, [fetchReports]);

  // Derived stats object to avoid accessing data.summary.x everywhere
  const displayStats = useMemo(() => {
    if (!data) return null;
    const { summary } = data;
    return {
      impressions: summary.totalImpressions,
      clicks: summary.totalClicks,
      ctr: summary.avgCtr,
      spend: summary.totalSpendMinor,
      spendByCurrency: summary.totalSpendByCurrency,
      campaigns: summary.totalCampaigns,
    };
  }, [data]);

  // Max values for bar charts
  const maxDailyImpressions = useMemo(() => {
    if (!data?.dailyTrend.length) return 0;
    return Math.max(...data.dailyTrend.map((d) => d.impressions), 1);
  }, [data]);

  const maxDailyClicks = useMemo(() => {
    if (!data?.dailyTrend.length) return 0;
    return Math.max(...data.dailyTrend.map((d) => d.clicks), 1);
  }, [data]);

  return (
    <>
      {/* Header */}
      <PageHeader title="Reports" />

      {/* Period selector */}
      <div className="dash-bar flex flex-nowrap items-center gap-2 overflow-x-auto [&>*]:shrink-0">
        {PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setPeriod(p.key)}
            aria-pressed={period === p.key}
            className={`dash-btn dash-btn--sm ${
              period === p.key ? 'dash-btn--primary' : 'dash-btn--secondary'
            }`}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setPeriod('custom')}
          aria-pressed={period === 'custom'}
          className={`dash-btn dash-btn--sm ${
            period === 'custom' ? 'dash-btn--primary' : 'dash-btn--secondary'
          }`}
        >
          Custom
        </button>

        {period === 'custom' && (
          <div className="ml-2 flex items-center gap-2">
            <input
              aria-label="Start date"
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
            />
            <span className="text-xs text-[var(--muted)]">to</span>
            <input
              aria-label="End date"
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
            />
            {customRangeError && (
              <span role="status" className="text-xs text-[var(--muted)]">
                {customRangeError}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Campaign filter */}
      <div className="dash-bar flex flex-wrap items-center gap-2">
        <select
          aria-label="Campaign"
          value={campaignFilter}
          onChange={(e) => setCampaignFilter(e.target.value)}
          className="h-10 min-w-0 flex-1 py-0 sm:max-w-xs"
        >
          <option value="">All campaigns</option>
          {[...campaignOptions].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={handleExportCsv}
          disabled={!dateRange || exporting}
          className="dash-btn dash-btn--secondary dash-btn--md ml-auto"
        >
          {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>

      {/* Loading & error */}
      {loading && <LoadingSpinner />}
      {error && (
        <Notice
          tone="bad"
          role="alert"
          actions={
            <button
              type="button"
              onClick={fetchReports}
              className="dash-btn dash-btn--secondary dash-btn--sm"
            >
              Retry
            </button>
          }
        >
          {error}
        </Notice>
      )}

      {data && !customRangeError && (
        <>
          {/* Summary stats */}
          <div className="dash-grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5">
            <Panel label="Impressions">
              <Stat label="Impressions" value={formatNumber(displayStats!.impressions)} />
            </Panel>
            <Panel label="Clicks">
              <Stat label="Clicks" value={formatNumber(displayStats!.clicks)} />
            </Panel>
            <Panel label="Avg CTR">
              <Stat label="Avg CTR" value={formatPercent(displayStats!.ctr * 100, 2)} />
            </Panel>
            <Panel label="Total spend">
              <Stat
                label="Total spend"
                value={formatCurrencyBreakdown(
                  displayStats!.spendByCurrency ?? { USD: displayStats!.spend },
                )}
                chip
              />
            </Panel>
            {/* Fifth figure starts its own row below 5 columns: span it so the strip has no empty tracks. */}
            <Panel label="Campaigns" className="max-lg:col-span-full">
              <Stat label="Campaigns" value={formatNumber(displayStats!.campaigns)} />
            </Panel>
          </div>

          {/* Daily trend chart */}
          {data.dailyTrend.length > 1 && (
            <div className="dash-grid dash-grid--2">
              <Panel>
                <h3 className="mb-3 text-sm font-semibold text-[var(--ink)]">
                  Daily impressions{' '}
                  <span className="font-normal text-[var(--muted)]">
                    ({data.dailyTrend.length} days)
                  </span>
                </h3>
                <div className="mb-2 flex h-20 items-end gap-1">
                  <MiniBar
                    values={data.dailyTrend.map((d) => d.impressions)}
                    maxValue={maxDailyImpressions}
                    color="bg-[var(--ink)]"
                    label={`Daily impressions across ${data.dailyTrend.length} days, total ${formatNumber(displayStats!.impressions)}`}
                  />
                </div>
                <div className="flex justify-between text-xs text-[var(--muted)]">
                  <span>{formatDateShort(data.dailyTrend[0].date)}</span>
                  <span>{formatDateShort(data.dailyTrend[data.dailyTrend.length - 1].date)}</span>
                </div>
              </Panel>
              <Panel>
                <h3 className="mb-3 text-sm font-semibold text-[var(--ink)]">
                  Daily clicks{' '}
                  <span className="font-normal text-[var(--muted)]">
                    ({data.dailyTrend.length} days)
                  </span>
                </h3>
                <div className="mb-2 flex h-20 items-end gap-1">
                  <MiniBar
                    values={data.dailyTrend.map((d) => d.clicks)}
                    maxValue={maxDailyClicks}
                    color="bg-[var(--ink)]"
                    label={`Daily clicks across ${data.dailyTrend.length} days, total ${formatNumber(displayStats!.clicks)}`}
                  />
                </div>
                <div className="flex justify-between text-xs text-[var(--muted)]">
                  <span>{formatDateShort(data.dailyTrend[0].date)}</span>
                  <span>{formatDateShort(data.dailyTrend[data.dailyTrend.length - 1].date)}</span>
                </div>
              </Panel>
            </div>
          )}

          {/* Campaign breakdown table */}
          <Panel label="Campaign breakdown" flush>
            <PanelHeader
              title="Campaign breakdown"
              action={
                data.rows.length > 0 ? (
                  <span className="text-xs text-[var(--muted)]">
                    {data.rows.length} campaign{data.rows.length !== 1 ? 's' : ''}
                  </span>
                ) : undefined
              }
            />

            {data.rows.length === 0 ? (
              <p className="px-[22px] pb-6 pt-2 text-sm text-[var(--muted)]">
                No campaign activity in this period.
              </p>
            ) : (
              <div
                className="overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="Campaign breakdown table, scrolls horizontally"
              >
                <table className="min-w-[680px]">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th className="text-right">Impressions</th>
                      <th className="text-right">Clicks</th>
                      <th className="text-right">CTR</th>
                      <th className="text-right">Spend</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((row) => (
                      <tr key={row.campaignId}>
                        <td className="font-medium text-[var(--ink)]">{row.campaignName}</td>
                        <td className="dash-mono text-right">{formatNumber(row.impressions)}</td>
                        <td className="dash-mono text-right">{formatNumber(row.clicks)}</td>
                        <td className="dash-mono text-right">{formatPercent(row.ctr * 100, 2)}</td>
                        <td className="dash-mono text-right">
                          {formatCurrency(row.spendMinor, row.currency)}
                        </td>
                        <td>
                          <StatusBadge status={row.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      <td className="dash-mono text-right">
                        {formatNumber(data.summary.totalImpressions)}
                      </td>
                      <td className="dash-mono text-right">
                        {formatNumber(data.summary.totalClicks)}
                      </td>
                      <td className="dash-mono text-right">
                        {formatPercent(data.summary.avgCtr * 100, 2)}
                      </td>
                      <td className="dash-mono text-right">
                        {formatCurrencyBreakdown(
                          data.summary.totalSpendByCurrency ?? {
                            USD: data.summary.totalSpendMinor,
                          },
                        )}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
