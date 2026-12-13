'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LoadingSpinner, StatusBadge } from '@/components';
import { ActionLink, Notice, PageHeader, Panel, Pill, Stat } from '@/components/dash';
import ModalDialog from '@/components/ui/modal-dialog';
import { getErrorMessage } from '@/lib/api/errors';
import { advertiserApi } from '@/lib/api/services';
import {
  bigintRatioPercent,
  formatCurrency,
  formatCurrencyBreakdown,
  formatRelativeTime,
} from '@/lib/format';

import {
  clampCampaignPage,
  getCampaignActions,
  getCampaignRejectionMessage,
} from './campaign-actions';

interface CreativeSummary {
  status: string;
  rejectionReason?: string | null;
}

interface Campaign {
  id: string;
  name: string;
  status: string;
  bidType: string;
  bidAmountMinor: bigint;
  budgetTotalMinor: bigint;
  budgetSpentMinor: bigint;
  currency: string;
  impressions: number;
  clicks: number;
  createdAt: string;
  rejectionReason?: string | null;
  creatives?: CreativeSummary[];
}

interface CampaignsData {
  campaigns: Campaign[];
  total: number;
}

function hasApprovedCreative(campaign: Campaign): boolean {
  return campaign.creatives?.some((creative) => creative.status === 'approved') ?? false;
}

export default function AdvertiserCampaignsPage() {
  const [data, setData] = useState<CampaignsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Campaign | null>(null);
  const [page, setPage] = useState(1);
  const [limit] = useState(20);
  const refreshRequestIdRef = useRef(0);

  const isActionLoading = (action: 'pause' | 'resume' | 'archive', id: string) =>
    actionLoading === `${action}:${id}`;
  const isCampaignBusy = (id: string) => actionLoading?.endsWith(`:${id}`) ?? false;

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestIdRef.current;
    setLoading(true);
    try {
      // A-074: use the bounded, paginated campaign list endpoint instead of
      // loading the entire dashboard and filtering client-side.
      const res = await advertiserApi.listCampaigns({
        page,
        limit,
        status: statusFilter || undefined,
      });
      if (refreshRequestIdRef.current !== requestId) return;
      const total = res.data.total ?? 0;
      setData({ campaigns: res.data.campaigns || [], total });
      // A fresh list means the last failure no longer describes the page.
      setError(null);
      const validPage = clampCampaignPage(page, total, limit);
      if (validPage !== page) setPage(validPage);
    } catch (err: unknown) {
      if (refreshRequestIdRef.current !== requestId) return;
      setError(getErrorMessage(err, 'Failed to load campaigns'));
    } finally {
      if (refreshRequestIdRef.current === requestId) setLoading(false);
    }
  }, [statusFilter, page, limit]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handlePause = async (id: string) => {
    setActionLoading(`pause:${id}`);
    try {
      await advertiserApi.pauseCampaign(id);
      await refresh();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to pause campaign'));
    } finally {
      setActionLoading(null);
    }
  };

  const handleResume = async (id: string) => {
    setActionLoading(`resume:${id}`);
    try {
      await advertiserApi.resumeCampaign(id);
      await refresh();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to resume campaign'));
    } finally {
      setActionLoading(null);
    }
  };

  const handleArchive = (campaign: Campaign) => {
    setArchiveTarget(campaign);
  };

  const confirmArchive = async () => {
    if (!archiveTarget) return;
    const target = archiveTarget;
    setArchiveTarget(null);
    setActionLoading(`archive:${target.id}`);
    try {
      await advertiserApi.archiveCampaign(target.id);
      await refresh();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to archive campaign'));
    } finally {
      setActionLoading(null);
    }
  };

  const totalBudgetByCurrency =
    data?.campaigns.reduce<Record<string, bigint>>((totals, campaign) => {
      totals[campaign.currency] = (totals[campaign.currency] ?? 0n) + campaign.budgetTotalMinor;
      return totals;
    }, {}) || {};
  const totalSpentByCurrency =
    data?.campaigns.reduce<Record<string, bigint>>((totals, campaign) => {
      totals[campaign.currency] = (totals[campaign.currency] ?? 0n) + campaign.budgetSpentMinor;
      return totals;
    }, {}) || {};
  const campaignCurrencies = Object.keys(totalBudgetByCurrency);
  const singleCurrency = campaignCurrencies.length === 1 ? campaignCurrencies[0] : null;
  const totalBudget = singleCurrency ? totalBudgetByCurrency[singleCurrency] : 0n;
  const totalSpent = singleCurrency ? (totalSpentByCurrency[singleCurrency] ?? 0n) : 0n;

  return (
    <>
      <PageHeader
        title="Campaigns"
        actions={
          <ActionLink href="/advertiser/campaigns/new" variant="primary">
            Create campaign
          </ActionLink>
        }
      />

      {loading && <LoadingSpinner />}
      {error && (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      )}

      {data && (
        <>
          <div className="dash-grid dash-grid--3">
            <Panel label="Total campaigns">
              <Stat label="Total campaigns" value={data.total.toString()} />
            </Panel>
            <Panel label={data.total > data.campaigns.length ? 'Page budget' : 'Total budget'}>
              <Stat
                label={data.total > data.campaigns.length ? 'Page budget' : 'Total budget'}
                value={formatCurrencyBreakdown(totalBudgetByCurrency)}
              />
            </Panel>
            <Panel
              label={data.total > data.campaigns.length ? 'Page budget spent' : 'Budget spent'}
            >
              <Stat
                label={data.total > data.campaigns.length ? 'Page budget spent' : 'Budget spent'}
                value={formatCurrencyBreakdown(totalSpentByCurrency)}
                detail={
                  singleCurrency && totalBudget > 0n
                    ? `${bigintRatioPercent(totalSpent, totalBudget, 1).toFixed(1)}% used`
                    : undefined
                }
              />
            </Panel>
          </div>

          {/* Filter */}
          <div
            className="dash-bar flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter campaigns by status"
          >
            {['', 'draft', 'submitted', 'approved', 'active', 'paused', 'rejected', 'archived'].map(
              (status) => (
                <button
                  type="button"
                  key={status || 'all'}
                  onClick={() => {
                    setStatusFilter(status);
                    setPage(1);
                  }}
                  aria-pressed={statusFilter === status}
                  className={`dash-btn dash-btn--sm ${
                    statusFilter === status ? 'dash-btn--primary' : 'dash-btn--secondary'
                  }`}
                >
                  {status ? status.charAt(0).toUpperCase() + status.slice(1) : 'All'}
                </button>
              ),
            )}
          </div>

          {/* Campaign list */}
          {data.campaigns.length === 0 ? (
            <Panel className="text-center">
              <p className="mb-4 text-sm text-[var(--muted)]">No campaigns found.</p>
              <ActionLink href="/advertiser/campaigns/new" variant="primary">
                Create your first campaign
              </ActionLink>
            </Panel>
          ) : (
            <Panel label="Campaigns" flush>
              <div className="dash-rows">
                {data.campaigns.map((campaign) => {
                  const rejectionMessage = getCampaignRejectionMessage(campaign);
                  const actions = getCampaignActions(campaign);
                  const textAction =
                    'dash-action dash-action--text cursor-pointer text-sm disabled:cursor-default disabled:opacity-50';
                  return (
                    <div key={campaign.id}>
                      {rejectionMessage ? (
                        <div className="mb-3">
                          <Notice tone="bad">Rejected: {rejectionMessage}</Notice>
                        </div>
                      ) : null}
                      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-3">
                            <StatusBadge status={campaign.status} />
                            <h3 className="font-medium text-[var(--ink)]">{campaign.name}</h3>
                            {campaign.status === 'approved' && !hasApprovedCreative(campaign) && (
                              <Pill tone="warn">Needs an approved creative</Pill>
                            )}
                            {campaign.status === 'approved' &&
                              hasApprovedCreative(campaign) &&
                              campaign.budgetSpentMinor >= campaign.budgetTotalMinor && (
                                <Pill tone="warn">Budget used up</Pill>
                              )}
                          </div>
                          <p className="mt-1 text-sm text-[var(--muted)]">
                            Budget {formatCurrency(campaign.budgetSpentMinor, campaign.currency)} of{' '}
                            {formatCurrency(campaign.budgetTotalMinor, campaign.currency)},{' '}
                            {campaign.impressions.toLocaleString()} impressions,{' '}
                            {campaign.clicks.toLocaleString()} clicks, created{' '}
                            {formatRelativeTime(campaign.createdAt)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-5">
                          {actions.canEdit && (
                            <ActionLink
                              href={`/advertiser/campaigns/${campaign.id}/edit`}
                              variant="text"
                            >
                              Edit
                            </ActionLink>
                          )}
                          {actions.canPause && (
                            <button
                              type="button"
                              onClick={() => handlePause(campaign.id)}
                              disabled={isCampaignBusy(campaign.id)}
                              className={textAction}
                            >
                              {isActionLoading('pause', campaign.id) ? 'Pausing…' : 'Pause'}
                            </button>
                          )}
                          {actions.canResume && (
                            <button
                              type="button"
                              onClick={() => handleResume(campaign.id)}
                              disabled={isCampaignBusy(campaign.id)}
                              className={textAction}
                            >
                              {isActionLoading('resume', campaign.id) ? 'Resuming…' : 'Resume'}
                            </button>
                          )}
                          {actions.canArchive && (
                            <button
                              type="button"
                              onClick={() => handleArchive(campaign)}
                              disabled={isCampaignBusy(campaign.id)}
                              className={`${textAction} !text-[var(--bad)]`}
                            >
                              {isActionLoading('archive', campaign.id) ? 'Archiving…' : 'Archive'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          )}
          {/* Pagination (A-074) */}
          {data.total > limit && (
            <div className="dash-bar flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="dash-btn dash-btn--secondary dash-btn--md"
              >
                Previous
              </button>
              <span className="text-sm text-[var(--copy)]">
                Page {page} of {Math.max(1, Math.ceil(data.total / limit))}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => p + 1)}
                disabled={page >= Math.ceil(data.total / limit)}
                className="dash-btn dash-btn--secondary dash-btn--md"
              >
                Next
              </button>
            </div>
          )}

          <ModalDialog
            open={archiveTarget !== null}
            onClose={() => setArchiveTarget(null)}
            labelledBy="archive-campaign-title"
          >
            <h3 id="archive-campaign-title" className="mb-2 font-semibold text-[var(--ink)]">
              Archive campaign
            </h3>
            <p className="mb-5 text-sm text-[var(--copy)]">
              Archive &ldquo;{archiveTarget?.name}&rdquo;? This permanently stops the campaign.
              Unspent funds remain in your advertiser balance.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setArchiveTarget(null)}
                className="dash-btn dash-btn--secondary dash-btn--md"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmArchive()}
                className="dash-btn dash-btn--danger dash-btn--md"
              >
                Archive
              </button>
            </div>
          </ModalDialog>
        </>
      )}
    </>
  );
}
