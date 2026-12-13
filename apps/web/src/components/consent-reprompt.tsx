'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/lib/api/client';
import { useAuth } from '@/lib/auth-context';
import { getRequiredConsentVersions } from '@/lib/consent-versions';

export default function ConsentRePrompt() {
  const { isAuthenticated } = useAuth();
  const router = useRouter();
  const [stale, setStale] = useState<string[]>([]);
  const [requiredVersions, setRequiredVersions] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [failed, setFailed] = useState(false);

  const check = useCallback(async () => {
    try {
      const [staleRes, versions] = await Promise.all([
        api.get<string[]>('/consent/stale'),
        getRequiredConsentVersions(),
      ]);
      setStale(Array.isArray(staleRes.data) ? staleRes.data : []);
      setRequiredVersions(versions ?? {});
    } catch {
      setStale([]);
      setRequiredVersions({});
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      void check();
    } else {
      setDismissed(false);
      setFailed(false);
      setStale([]);
    }
  }, [isAuthenticated, check]);

  const visible = isAuthenticated && stale.length > 0 && !dismissed;
  const barRef = useRef<HTMLDivElement>(null);

  // The bar is fixed to the top of the viewport, so reserve its height on the
  // body while it shows. That keeps it from covering the page title.
  useEffect(() => {
    const bar = barRef.current;
    if (!visible || !bar) return;
    const reserve = () => {
      document.body.style.paddingTop = `${bar.offsetHeight}px`;
    };
    reserve();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reserve);
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      document.body.style.paddingTop = '';
    };
  }, [visible]);

  if (!visible) return null;

  const acceptAll = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await Promise.all(
        stale.map((purpose) => {
          const version = requiredVersions[purpose];
          if (!version) {
            throw new Error(`Missing required consent version for ${purpose}`);
          }
          return api.post('/consent', {
            purpose,
            // Post the server-required version for this purpose, not a
            // hard-coded constant. If the backend bumps a policy version the
            // web must pick it up automatically.
            version,
            granted: true,
            metadata: { method: 're_prompt' },
          });
        }),
      );
      // Re-check: keep the banner up if any purpose is still reported stale
      // (e.g. a server write failed or returned an unrecorded version).
      const { data } = await api.get<string[]>('/consent/stale');
      setStale(Array.isArray(data) ? data : []);
      if (Array.isArray(data) && data.length === 0) setDismissed(true);
      else setFailed(true);
    } catch {
      // Keep the banner up if the server sync failed, and say so.
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const review = () => {
    setDismissed(true);
    router.push('/privacy');
  };

  return (
    <div
      ref={barRef}
      role="alert"
      aria-label="Consent update required"
      className="fixed top-0 inset-x-0 z-50 px-4 pt-4 sm:px-6"
    >
      <div className="mx-auto max-w-3xl bg-white border border-brand-200 rounded-2xl shadow-lg shadow-surface-300/30 p-5 flex flex-col sm:flex-row sm:items-center gap-4">
        <p className="text-surface-600 text-[13px] leading-relaxed flex-1">
          We updated our privacy policy and terms. Review and accept them to keep using your
          account.
          {failed && (
            <span className="block mt-1 font-medium text-red-600">
              We couldn’t save your answer. Check your connection and try again.
            </span>
          )}
        </p>
        <div className="cookie-consent-actions flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={review}
            className="px-4 py-2.5 rounded-full text-[13px] font-medium text-surface-600 hover:bg-surface-100 transition-colors"
          >
            Review
          </button>
          <button
            type="button"
            onClick={acceptAll}
            disabled={busy}
            className="px-5 py-2.5 rounded-full text-[13px] font-medium bg-[var(--happy-accent)] text-[var(--on-happy-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Accept'}
          </button>
        </div>
      </div>
    </div>
  );
}
