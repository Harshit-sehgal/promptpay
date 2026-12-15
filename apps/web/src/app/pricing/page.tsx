import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = {
  title: 'Beta pricing for developers and sponsors - Ateva',
  description:
    'Ateva private beta: wait-state verification is free and live advertiser billing and participant payouts are not yet enabled.',
};

export default function PricingPage() {
  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div className="mb-12 max-w-2xl">
          <h1 className="font-serif text-4xl md:text-[44px] font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 mb-4">
            Free during the private beta
          </h1>
          <p className="text-surface-600 text-base leading-7">
            Live billing and participant payouts stay off until their production reviews are
            complete.
          </p>
        </div>

        <div className="pricing-split">
          <section aria-labelledby="pricing-developers">
            <h2 id="pricing-developers">Developers</h2>
            <p className="pricing-split__price">Free</p>
            <p>No card required for the private beta.</p>
            <Link href="/#waitlist">Join the waitlist</Link>
          </section>
          <section aria-labelledby="pricing-sponsors">
            <h2 id="pricing-sponsors">Sponsors</h2>
            <p className="pricing-split__price">No charge yet</p>
            <p>Advertising is not open yet. Nothing is billed during the beta.</p>
            <Link href="/advertisers#advertiser-waitlist">Join the sponsor waitlist</Link>
          </section>
        </div>

        <section aria-labelledby="money-after-launch" className="mt-16 max-w-2xl">
          <h2
            id="money-after-launch"
            className="text-[22px] font-semibold leading-[1.15] tracking-[-0.01em] text-surface-900 mb-3"
          >
            How money will move after launch
          </h2>
          <div className="space-y-4 text-base leading-7 text-surface-600">
            <p>
              Advertiser billing and participant compensation are separate. There is no automatic
              split of a customer payment.
            </p>
            <p>
              An advertiser buys campaign delivery from Ateva. Dodo Payments handles that
              transaction and settles it to Ateva. Dodo does not pay participants.
            </p>
            <p>
              If rewards launch, Ateva calculates each participant’s compensation after verification
              and pays it through a separately approved payout provider. The{' '}
              <Link href="/payout-policy" className="underline underline-offset-2">
                payout policy
              </Link>{' '}
              has the details.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
