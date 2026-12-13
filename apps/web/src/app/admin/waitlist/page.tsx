'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LoadingSpinner, StatusBadge } from '@/components';
import { audienceLabel } from '@/components/admin/people/types';
import { Notice, PageHeader, Panel } from '@/components/dash';
import { getErrorMessage } from '@/lib/api/errors';
import { adminApi } from '@/lib/api/services';
import { formatRelativeTime } from '@/lib/format';

type WaitlistStatus = 'pending' | 'invited' | 'onboarded' | 'declined';
type AudienceFilter = '' | 'developer' | 'advertiser' | 'both';

const AUDIENCE_OPTIONS: Array<{ value: AudienceFilter; label: string }> = [
  { value: '', label: 'All audiences' },
  { value: 'developer', label: 'Developers' },
  { value: 'advertiser', label: 'Advertisers' },
  { value: 'both', label: 'Both' },
];

interface WaitlistEntry {
  id: string;
  email: string;
  company: string | null;
  country: string | null;
  status: WaitlistStatus;
  consent: boolean;
  source: string;
  createdAt: string;
}

interface WaitlistResponse {
  rows: WaitlistEntry[];
  total: number;
  page: number;
  limit: number;
}

const PAGE_SIZE = 50;

const STATUS_OPTIONS: Array<{ value: '' | WaitlistStatus; label: string }> = [
  { value: '', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'invited', label: 'Invited' },
  { value: 'onboarded', label: 'Onboarded' },
  { value: 'declined', label: 'Declined' },
];

function formatWaitlistTooltipTimestamp(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Unknown date';
}

function formatStatus(status: WaitlistStatus): string {
  return status.replace(/_/g, ' ');
}

export default function AdminWaitlistPage() {
  const [entries, setEntries] = useState<WaitlistEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<'' | WaitlistStatus>('');
  const [sourceFilter, setSourceFilter] = useState<AudienceFilter>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadRequestIdRef = useRef(0);

  const loadWaitlist = useCallback(() => {
    const requestId = ++loadRequestIdRef.current;
    setLoading(true);
    setError(null);

    adminApi
      .getWaitlist({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(sourceFilter ? { source: sourceFilter } : {}),
        page,
        limit: PAGE_SIZE,
      })
      .then((res: { data: WaitlistResponse }) => {
        if (loadRequestIdRef.current !== requestId) return;
        setEntries(res.data.rows || []);
        setTotal(res.data.total || 0);
      })
      .catch((err: unknown) => {
        if (loadRequestIdRef.current !== requestId) return;
        setError(getErrorMessage(err, 'Failed to load waitlist'));
      })
      .finally(() => {
        if (loadRequestIdRef.current === requestId) setLoading(false);
      });
  }, [page, statusFilter, sourceFilter]);

  useEffect(() => {
    loadWaitlist();
  }, [loadWaitlist]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader title="Waitlist" lede="Signups from the advertiser and developer waitlists." />

      <div className="dash-bar flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="dash-eyebrow mb-1.5 block">Status</span>
          <select
            id="admin-waitlist-status"
            value={statusFilter}
            onChange={(event) => {
              setStatusFilter(event.target.value as '' | WaitlistStatus);
              setPage(1);
            }}
            className="h-9 px-4 py-0 text-sm"
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value || 'all'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="dash-eyebrow mb-1.5 block">Audience</span>
          <select
            id="admin-waitlist-audience"
            value={sourceFilter}
            onChange={(event) => {
              setSourceFilter(event.target.value as AudienceFilter);
              setPage(1);
            }}
            className="h-9 px-4 py-0 text-sm"
          >
            {AUDIENCE_OPTIONS.map((option) => (
              <option key={option.value || 'all-audiences'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <p className="ml-auto flex h-9 items-center text-sm text-[var(--muted)]" aria-live="polite">
          {total.toLocaleString()} signup{total === 1 ? '' : 's'}
        </p>
      </div>

      {loading && <LoadingSpinner />}
      {error && (
        <Notice
          tone="bad"
          role="alert"
          actions={
            <button
              type="button"
              onClick={loadWaitlist}
              className="dash-btn dash-btn--secondary dash-btn--sm"
            >
              Retry
            </button>
          }
        >
          {error}
        </Notice>
      )}

      <Panel label="Waitlist" flush>
        {!loading && !error && entries.length === 0 ? (
          <p className="px-[22px] py-5 text-sm text-[var(--muted)]">
            No waitlist signups match this filter.
          </p>
        ) : (
          <div
            className="overflow-x-auto"
            tabIndex={0}
            role="region"
            aria-label="Waitlist table, scrolls horizontally"
          >
            <table className="min-w-[900px]">
              <thead>
                <tr>
                  <th>Joined</th>
                  <th>Email</th>
                  <th>Company</th>
                  <th>Country</th>
                  <th>Status</th>
                  <th>Consent</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="whitespace-nowrap text-xs tabular-nums">
                      <time
                        dateTime={entry.createdAt}
                        title={formatWaitlistTooltipTimestamp(entry.createdAt)}
                      >
                        {formatRelativeTime(entry.createdAt)}
                      </time>
                    </td>
                    <td className="text-[var(--ink)]">{entry.email}</td>
                    <td>{entry.company || 'Not given'}</td>
                    <td>{entry.country || 'Not given'}</td>
                    <td>
                      <StatusBadge status={formatStatus(entry.status)} />
                    </td>
                    <td>{entry.consent ? 'Granted' : 'Not given'}</td>
                    <td className="text-xs">{audienceLabel(entry.source)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="dash-bar flex items-center justify-between text-sm">
        <span className="text-[var(--muted)]">
          Page {page} of {totalPages}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            disabled={page <= 1 || loading}
            className="dash-btn dash-btn--secondary dash-btn--sm"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
            disabled={page >= totalPages || loading}
            className="dash-btn dash-btn--secondary dash-btn--sm"
          >
            Next
          </button>
        </div>
      </div>

      <p className="text-[13px] text-[var(--muted)]">
        Read only. Status changes and erasure are done elsewhere.
      </p>
    </>
  );
}
