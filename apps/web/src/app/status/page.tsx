'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SiteHeader } from '@/components/site-header';
import { getErrorMessage } from '@/lib/api/errors';
import { systemApi } from '@/lib/api/services';

interface HealthData {
  status: 'ok' | 'unavailable' | string;
  timestamp: string;
  uptimeSeconds?: number;
  database?: string | { status: string; error: string };
  redis?: {
    status: 'connected' | 'error' | 'not_configured';
    latencyMs?: number;
    error?: string;
  };
}

export default function StatusPage() {
  const [data, setData] = useState<HealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const fetchRequestIdRef = useRef(0);
  const inFlightRef = useRef(false);

  const fetchHealth = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const requestId = ++fetchRequestIdRef.current;
    setLoading(true);
    try {
      const res = await systemApi.getHealth();
      if (fetchRequestIdRef.current !== requestId) return;
      setData(res.data as HealthData);
      setLastUpdatedAt(new Date());
      setError(null);
    } catch (requestError) {
      if (fetchRequestIdRef.current !== requestId) return;
      setError(getErrorMessage(requestError, 'Check again in a moment.'));
    } finally {
      inFlightRef.current = false;
      if (fetchRequestIdRef.current === requestId) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchHealth();
    const interval = setInterval(() => void fetchHealth(), 15000);
    return () => {
      fetchRequestIdRef.current += 1;
      clearInterval(interval);
    };
  }, [fetchHealth]);

  const dbConnected = data?.database === 'connected';
  const redisState = data?.redis?.status;
  const overallHealthy =
    data?.status === 'ok' && dbConnected && (!redisState || redisState !== 'error');
  const parsedTimestamp = data ? new Date(data.timestamp) : null;
  const validTimestamp =
    parsedTimestamp && Number.isFinite(parsedTimestamp.getTime()) ? parsedTimestamp : null;
  const displayTime = lastUpdatedAt ?? validTimestamp;

  type ServiceState = 'available' | 'outage' | 'off';
  const services: { name: string; state: ServiceState }[] = data
    ? (
        [
          { name: 'Platform API', state: data.status === 'ok' ? 'available' : 'outage' },
          { name: 'Database', state: dbConnected ? 'available' : 'outage' },
          {
            name: 'Rate limiting',
            state:
              redisState === 'connected' ? 'available' : redisState === 'error' ? 'outage' : 'off',
          },
        ] satisfies { name: string; state: ServiceState }[]
      ).filter((service) => service.state !== 'off')
    : [];
  const stateLabel = { available: 'Available', outage: 'Outage', off: 'Not configured' };

  const summary = error
    ? 'We can’t reach the platform right now.'
    : loading && !data
      ? 'Checking services…'
      : overallHealthy
        ? 'All services are operating normally.'
        : 'Some services are having problems.';
  const dotColor = error
    ? 'status-board__dot--outage'
    : loading && !data
      ? 'status-board__dot--off'
      : overallHealthy
        ? 'status-board__dot--available'
        : 'status-board__dot--degraded';

  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <h1 className="font-serif text-4xl md:text-[44px] font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 mb-12">
          System status
        </h1>

        <section aria-label="Service status" className="status-board">
          <p role="status" aria-live="polite" className="status-board__summary">
            <span aria-hidden="true" className={`status-board__dot ${dotColor}`} />
            {summary}
          </p>
          {services.length > 0 && (
            <ul className="status-board__list">
              {services.map((s) => (
                <li key={s.name}>
                  <span>{s.name}</span>
                  <span className={`status-board__state status-board__state--${s.state}`}>
                    {stateLabel[s.state]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="mt-6 space-y-2 text-base leading-7 text-surface-600">
          {error && (
            <p>
              {error}{' '}
              <button type="button" onClick={fetchHealth} className="status-board__retry">
                Try again
              </button>
            </p>
          )}
          <p>
            If you’re having a problem that isn’t listed here,{' '}
            <Link
              href="/feedback"
              className="font-medium text-brand-700 underline underline-offset-2"
            >
              send feedback
            </Link>
            .
          </p>
          <p>This page covers the platform itself, not individual accounts or campaigns.</p>
          {displayTime && (
            <p className="text-surface-500">
              Last checked{' '}
              {displayTime.toLocaleTimeString([], {
                hour: 'numeric',
                minute: '2-digit',
              })}
              .
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
