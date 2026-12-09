import type { Metadata } from 'next';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = {
  title: 'Manifesto - Ateva',
  description:
    'The Ateva manifesto: developer attention is respected, privacy is non-negotiable, and participant compensation must be transparent and independently defined.',
};

export default function ManifestoPage() {
  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div className="max-w-2xl">
          <h1 className="font-serif text-4xl md:text-[44px] font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 mb-6">
            Manifesto
          </h1>
          <div className="text-surface-600 text-base leading-7 space-y-6">
            <p className="text-xl leading-8 text-surface-900">
              Developer attention should be respected. Any reward system must be transparent,
              verifiable and paid by Ateva, not passed through from advertisers.
            </p>

            <h2 className="text-[22px] font-semibold leading-[1.15] tracking-[-0.01em] text-surface-900 mt-10 mb-3">
              Waiting time
            </h2>
            <p>
              AI coding agents, builds, tests and deployments create natural waiting periods. Ateva
              is exploring whether a small, clearly labelled sponsor surface can fit those moments
              without interrupting the developer or pretending to be part of the agent output.
            </p>

            <h2 className="text-[22px] font-semibold leading-[1.15] tracking-[-0.01em] text-surface-900 mt-10 mb-3">
              What Ateva does not collect
            </h2>
            <p>
              Ateva does not need source code, prompts, terminal output, file contents, secrets or
              repository names to verify an eligible wait state. The product is designed around a
              narrow telemetry allowlist and explicit user consent.
            </p>

            <h2 className="text-[22px] font-semibold leading-[1.15] tracking-[-0.01em] text-surface-900 mt-10 mb-3">
              Rewards are paid by Ateva
            </h2>
            <p>
              If participant rewards launch, Ateva will publish a reward schedule based on verified
              eligible activity. That schedule is independent from advertiser campaign pricing.
              Advertisers buy a service from Ateva. Ateva pays any rewards itself, through an
              approved payout provider.
            </p>

            <h2 className="text-[22px] font-semibold leading-[1.15] tracking-[-0.01em] text-surface-900 mt-10 mb-3">
              Verification comes before monetization
            </h2>
            <p>
              The private beta is telemetry-only. Rewards and live campaign billing remain disabled
              until the relevant verification, fraud, payment and payout controls are independently
              reviewed and production-ready.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
