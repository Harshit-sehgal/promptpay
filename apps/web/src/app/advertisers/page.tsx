import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';
import { WaitlistSignup } from '@/components/waitlist-signup';

const SPONSOR_NOTES = [
  {
    title: 'Agent wait states',
    body: 'A card appears only while a developer’s AI agent is working, and it is always labelled Sponsored.',
  },
  {
    title: 'Verified delivery',
    body: 'A view reaches reporting only after render, visibility, session, duplicate, and fraud checks pass.',
  },
];

export default function AdvertisersPage() {
  return (
    <div className="public-page min-h-screen bg-white">
      <SiteHeader />

      <main id="main-content" tabIndex={-1} className="px-8 py-16 lg:py-24">
        <div className="relative mx-auto grid max-w-[1240px] gap-14 lg:grid-cols-[.9fr_1.1fr] lg:items-start lg:gap-20">
          <div className="lg:pt-6">
            <h1 className="public-advertisers__title max-w-2xl font-serif font-normal leading-[1.05] tracking-[-0.04em] text-surface-950">
              Reach developers while their agent works.
            </h1>
            <p className="mt-7 max-w-xl text-pretty text-[17px] leading-8 text-surface-600">
              Ateva shows one labelled sponsor card to developers while their AI coding agent works.
              Advertising is not open yet.
            </p>

            <dl className="mt-10 border-y border-surface-200/80">
              {SPONSOR_NOTES.map((note) => (
                <div
                  key={note.title}
                  className="grid gap-2 border-b border-surface-200/80 py-5 last:border-b-0 sm:grid-cols-[170px_1fr] sm:items-start sm:gap-4"
                >
                  <dt className="contents">
                    <span className="text-sm font-semibold text-surface-900">{note.title}</span>
                  </dt>
                  <dd className="m-0 text-[15px] leading-6 text-surface-600">{note.body}</dd>
                </div>
              ))}
            </dl>

            <div className="mt-10 flex flex-wrap gap-x-6 gap-y-3 text-sm">
              <Link
                href="/advertiser-policy"
                className="wl-link-u font-medium text-brand-700 underline underline-offset-[3px]"
              >
                Advertiser policy
              </Link>
              <Link
                href="/pricing"
                className="wl-link-u font-medium text-brand-700 underline underline-offset-[3px]"
              >
                Beta pricing
              </Link>
              <Link
                href="/faq"
                className="wl-link-u font-medium text-brand-700 underline underline-offset-[3px]"
              >
                FAQ
              </Link>
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-[620px] lg:mx-0 lg:ml-auto">
            <section
              id="advertiser-waitlist"
              className="public-advertiser-form__surface relative p-6 sm:p-9"
            >
              <div className="mb-7 border-b border-surface-200/80 pb-6">
                <h2 className="font-serif text-3xl font-normal tracking-[-0.025em] text-surface-950 sm:text-4xl">
                  Advertiser waitlist
                </h2>
                <p className="mt-3 max-w-lg text-sm leading-6 text-surface-500">
                  Billing is closed during the private beta. Leave your details and we&rsquo;ll be
                  in touch.
                </p>
              </div>
              <WaitlistSignup />
              <p className="mt-6 text-sm text-surface-500">
                Joining is free and doesn’t start a campaign.
              </p>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
