import type { Metadata } from 'next';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = {
  title: 'Changelog - Ateva',
  description: 'Ateva release notes.',
};

// The previous entries announced a public launch and live PayPal and Wise
// payouts, which the rest of the site says are not available in the private
// beta. Release notes start here once there is a release to describe.
export default function ChangelogPage() {
  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div className="max-w-2xl">
          <h1 className="font-serif text-4xl md:text-[44px] font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 mb-4">
            Changelog
          </h1>
          <p className="text-surface-600 text-base leading-7 max-w-xl">
            Ateva is in private beta. Release notes will appear here when the beta opens to
            everyone.
          </p>
        </div>
      </main>
    </div>
  );
}
