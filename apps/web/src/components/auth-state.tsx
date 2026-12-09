'use client';

import type { ReactNode } from 'react';

import { AuthShell } from './auth-shell';
import { LoadingSpinner } from './loading-spinner';
import { Button } from './ui/button';

/**
 * Route-level auth states use the same shell as the actual forms. Keeping the
 * frame present during a streamed/loading/error state prevents a jarring
 * full-viewport style switch and keeps the recovery action predictable.
 */
export function AuthLoadingState({ label = 'Loading account access' }: { label?: string }) {
  return (
    <AuthShell>
      <div className="flex min-h-[320px] items-center justify-center" aria-label={label}>
        <LoadingSpinner size="md" />
      </div>
    </AuthShell>
  );
}

export function AuthErrorState({
  description,
  reset,
}: {
  description: ReactNode;
  reset: () => void;
}) {
  return (
    <AuthShell>
      <div className="mx-auto w-full max-w-sm text-center">
        <h1 className="font-serif text-4xl font-normal leading-none tracking-[-0.035em] text-surface-950">
          Something went wrong
        </h1>
        <p className="mt-4 text-sm leading-6 text-surface-600">{description}</p>
        <Button type="button" variant="brand" size="lg" onClick={reset} className="mt-7">
          Try again
        </Button>
      </div>
    </AuthShell>
  );
}
