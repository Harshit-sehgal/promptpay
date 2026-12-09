import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = {
  title: 'Contact - Ateva',
  description: 'Get help with your Ateva account, the private beta or advertising.',
};

const POLICIES: [string, string][] = [
  ['Privacy policy', '/privacy'],
  ['Terms of service', '/terms'],
  ['Payout policy', '/payout-policy'],
  ['Advertiser policy', '/advertiser-policy'],
  ['Security', '/security'],
  ['FAQ', '/faq'],
];

export default function ContactPage() {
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
            Contact
          </h1>
          <p className="text-surface-600 text-base leading-7">
            For questions about your account, the beta or advertising, use the{' '}
            <Link
              href="/feedback"
              className="font-medium text-brand-700 underline underline-offset-2"
            >
              feedback form
            </Link>
            . Security reports go through the same form.
          </p>
        </div>

        <section aria-labelledby="policies">
          <h2 id="policies" className="text-xl font-semibold text-surface-900 mb-4">
            Read more
          </h2>
          <ul className="tool-list">
            {POLICIES.map(([label, href]) => (
              <li key={href}>
                <Link href={href} className="text-surface-900 hover:underline underline-offset-2">
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <p className="mt-10 text-sm leading-6 text-surface-500">
          Never share your password or two-factor codes with anyone. Ateva support will never ask
          for them.
        </p>
      </main>
    </div>
  );
}
