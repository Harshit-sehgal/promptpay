'use client';

import type { AxiosResponse } from 'axios';
import { useEffect, useState } from 'react';
import { LoadingSpinner, StatusBadge } from '@/components';
import { Notice, PageHeader, Panel, PanelHeader, Stat } from '@/components/dash';
import { getErrorMessage } from '@/lib/api/errors';
import { ledgerApi } from '@/lib/api/services';
import { formatCurrency, formatCurrencyBreakdown, formatDate, humanizeEnum } from '@/lib/format';

interface EarningsEntry {
  id: string;
  userId: string;
  status: string;
  amountMinor: bigint;
  currency: string;
  entryType: string;
  description?: string;
  createdAt: string;
  availableAt?: string;
}

interface EarningsResponse {
  entries: EarningsEntry[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export default function DevEarningsPage() {
  const [data, setData] = useState<EarningsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const limit = 50;

  useEffect(() => {
    setLoading(true);
    (
      ledgerApi.getHistory({ status: statusFilter || undefined, page, limit }) as Promise<
        AxiosResponse<EarningsResponse>
      >
    )
      .then((res) => {
        setData(res.data);
        setError(null);
      })
      .catch((err: unknown) => setError(getErrorMessage(err, 'Failed to load earnings')))
      .finally(() => setLoading(false));
  }, [page, statusFilter]);

  const totalsByStatus =
    data?.entries.reduce<Record<string, Record<string, bigint>>>((acc, e) => {
      if (!acc[e.status]) acc[e.status] = {};
      acc[e.status][e.currency] = (acc[e.status][e.currency] ?? 0n) + e.amountMinor;
      return acc;
    }, {}) || {};

  return (
    <>
      <PageHeader
        title="Earnings ledger"
        lede="Every earning, with its status and the date it becomes available."
      />

      {/* Status summary */}
      <div className="dash-grid dash-grid--4">
        <Panel label="Estimated">
          <Stat
            label="Estimated"
            value={formatCurrencyBreakdown(totalsByStatus.estimated || {})}
            detail="Recorded but not confirmed"
          />
        </Panel>
        <Panel label="Pending">
          <Stat
            label="Pending"
            value={formatCurrencyBreakdown(totalsByStatus.pending || {})}
            detail="In review or hold window"
          />
        </Panel>
        <Panel label="Confirmed">
          <Stat
            label="Confirmed"
            value={formatCurrencyBreakdown(totalsByStatus.confirmed || {})}
            detail="Eligible for payout allocation"
          />
        </Panel>
        <Panel label="Held">
          <Stat
            label="Held"
            value={formatCurrencyBreakdown(totalsByStatus.held || {})}
            detail="Temporarily blocked for review"
          />
        </Panel>
      </div>
      <p className="-mt-3 text-[13px] text-[var(--muted)]">Totals for the entries on this page.</p>

      {/* Filter */}
      <div className="dash-bar flex flex-wrap items-center gap-2">
        {['', 'estimated', 'pending', 'confirmed', 'held', 'paid', 'reversed'].map((status) => (
          <button
            key={status || 'all'}
            type="button"
            onClick={() => {
              setStatusFilter(status);
              setPage(1);
            }}
            aria-pressed={statusFilter === status}
            className={`dash-btn dash-btn--sm ${
              statusFilter === status ? 'dash-btn--primary' : 'dash-btn--secondary'
            }`}
          >
            {status ? humanizeEnum(status) : 'All'}
          </button>
        ))}
      </div>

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

      {data && (
        <Panel label="Earnings ledger" flush>
          {data.entries.length === 0 ? (
            <>
              <PanelHeader title="Ledger" />
              <p className="px-6 py-10 text-center text-sm text-balance text-[var(--muted)]">
                Nothing earned yet. Entries appear here once rewards launch.
              </p>
            </>
          ) : (
            <div
              className="overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Earnings ledger table, scrolls horizontally"
            >
              <table className="min-w-[760px]">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Description</th>
                    <th>Status</th>
                    <th className="text-right">Amount</th>
                    <th className="text-right">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((entry) => (
                    <tr key={entry.id}>
                      <td>{formatDate(entry.createdAt)}</td>
                      <td className="font-medium text-[var(--ink)]">
                        {entry.description || `${humanizeEnum(entry.entryType)} entry`}
                      </td>
                      <td>
                        <StatusBadge status={entry.status} />
                      </td>
                      <td className="dash-mono text-right text-[var(--ink)]">
                        {formatCurrency(entry.amountMinor, entry.currency)}
                      </td>
                      <td className="text-right text-xs">
                        {entry.availableAt ? formatDate(entry.availableAt) : 'Not scheduled'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.totalPages > 1 && (
            <div className="flex items-center justify-between gap-4 border-t border-[var(--hair)] px-[22px] py-4">
              <button
                type="button"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={page <= 1 || loading}
                className="dash-btn dash-btn--secondary dash-btn--sm"
              >
                Previous
              </button>
              <span className="text-xs text-[var(--muted)]">
                Page {data.page} of {data.totalPages} · {data.total} entries
              </span>
              <button
                type="button"
                onClick={() => setPage((current) => Math.min(data.totalPages, current + 1))}
                disabled={page >= data.totalPages || loading}
                className="dash-btn dash-btn--secondary dash-btn--sm"
              >
                Next
              </button>
            </div>
          )}
        </Panel>
      )}
    </>
  );
}
