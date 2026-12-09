import * as Sentry from '@sentry/nextjs';

import { sentrySampleRate } from './lib/sentry-sample-rate';

const dsn = process.env.SENTRY_DSN;
const environment = process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development';

if (dsn) {
  Sentry.init({
    dsn,
    environment,
    tracesSampleRate: sentrySampleRate(environment, process.env.SENTRY_TRACES_SAMPLE_RATE),
  });
}
