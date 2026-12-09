/**
 * Sentry trace and profile sampling rate for the web server and edge runtimes.
 *
 * `SENTRY_TRACES_SAMPLE_RATE` overrides the default when it is a number from 0
 * to 1. A missing, empty, non-numeric or out-of-range value falls back to the
 * default, so a bad manifest can never send every request to Sentry.
 *
 * Default: 1.0 in `development` and `test` (local work), 0.1 everywhere else.
 * Same rule as `apps/api/src/common/utils/sentry-sample-rate.ts`; keep the two
 * in step. The browser keeps its own consent-gated rate in client-monitoring.ts.
 */
export const DEPLOYED_SAMPLE_RATE = 0.1;
export const LOCAL_SAMPLE_RATE = 1.0;

export function sentrySampleRate(environment: string, raw: string | undefined): number {
  const fallback =
    environment === 'development' || environment === 'test'
      ? LOCAL_SAMPLE_RATE
      : DEPLOYED_SAMPLE_RATE;
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return fallback;
  return parsed;
}
