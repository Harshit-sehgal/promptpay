'use client';

import type { AxiosResponse } from 'axios';
import { useEffect, useState } from 'react';
import { LoadingSpinner, StatusBadge } from '@/components';
import { Notice, PageHeader, Panel, PanelHeader, Pill, Stat, type Tone } from '@/components/dash';
import { getErrorMessage } from '@/lib/api/errors';
import { developerApi } from '@/lib/api/services';
import { formatRelativeTime, humanizeEnum } from '@/lib/format';

interface TrustFactor {
  key: string;
  label: string;
  points: number;
  maxPoints: number;
  detail: string;
}

interface TrustInfo {
  score: number;
  band: 'low' | 'medium' | 'high' | 'excellent';
  factors: TrustFactor[];
  openFlags: Array<{
    id: string;
    severity: string;
    reason: string;
    createdAt: string;
  }>;
  recentPenalties: Array<{
    id: string;
    severity: string;
    type: string;
    description: string;
    appliedAt: string;
  }>;
}

export default function DevTrustPage() {
  const [data, setData] = useState<TrustInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (developerApi.getTrust() as Promise<AxiosResponse<TrustInfo>>)
      .then((res) => setData(res.data))
      .catch((err: unknown) => setError(getErrorMessage(err, 'Failed to load trust info')))
      .finally(() => setLoading(false));
  }, []);

  const bandTone = (band: TrustInfo['band']): Tone => {
    switch (band) {
      case 'excellent':
      case 'high':
        return 'ok';
      case 'medium':
        return 'warn';
      case 'low':
      default:
        return 'bad';
    }
  };

  return (
    <>
      <PageHeader title="Trust" lede="How Ateva scores your account for fraud risk." />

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

      {!loading && !error && !data && (
        <Panel label="Trust details unavailable">
          <p className="text-center text-sm text-[var(--muted)]">
            Trust details are not available yet.
          </p>
        </Panel>
      )}

      {data && (
        <>
          <Panel label="Trust score">
            <Stat
              label="Trust score"
              value={`${data.score}/100`}
              detail={
                <Pill
                  tone={bandTone(data.band)}
                >{`${data.band.charAt(0).toUpperCase()}${data.band.slice(1).toLowerCase()} band`}</Pill>
              }
            />
          </Panel>

          {/* Score breakdown */}
          <Panel label="Score breakdown">
            <PanelHeader title="Score breakdown" />
            <div className="grid gap-5">
              {data.factors.map((factor) => (
                <div key={factor.key} className="grid grid-cols-[1fr_auto] items-center gap-4">
                  <div>
                    <p className="text-[15px] font-medium text-[var(--ink)]">{factor.label}</p>
                    <p className="mt-0.5 text-[13px] text-[var(--muted)]">{factor.detail}</p>
                  </div>
                  <p className="dash-mono text-lg text-[var(--ink)]">
                    {factor.maxPoints === 0 ? (
                      factor.points === 0 ? (
                        <span className="text-[var(--quiet)]">None</span>
                      ) : (
                        `−${Math.abs(factor.points)}`
                      )
                    ) : (
                      <>
                        {factor.points}
                        <span className="text-[var(--quiet)]"> / {factor.maxPoints}</span>
                      </>
                    )}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-5 border-t border-[var(--hair)] pt-4 text-[13px] text-[var(--muted)]">
              Your score is these rows added together, kept between 0 and 100.
            </p>
          </Panel>

          {/* Open flags */}
          <Panel label="Open fraud flags list" flush>
            <PanelHeader title="Open fraud flags" />
            {data.openFlags.length === 0 ? (
              <p className="py-10 text-center text-sm text-[var(--muted)]">No open flags.</p>
            ) : (
              <div className="dash-rows">
                {data.openFlags.map((flag) => (
                  <div key={flag.id} className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-[var(--ink)]">
                        {humanizeEnum(flag.reason)}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--muted)]">
                        Detected {formatRelativeTime(flag.createdAt)}
                      </p>
                    </div>
                    <StatusBadge status={flag.severity} />
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {/* Recent penalties */}
          <Panel label="Recent penalties list" flush>
            <PanelHeader title="Recent penalties" />
            {data.recentPenalties.length === 0 ? (
              <p className="py-10 text-center text-sm text-[var(--muted)]">No penalties.</p>
            ) : (
              <div className="dash-rows">
                {data.recentPenalties.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-[var(--ink)]">{p.description}</p>
                      <p className="mt-0.5 text-xs text-[var(--muted)]">
                        {formatRelativeTime(p.appliedAt)}
                      </p>
                    </div>
                    <StatusBadge status={p.severity} />
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
