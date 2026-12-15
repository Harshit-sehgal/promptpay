import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';
import { WaitlistSignup } from '@/components/waitlist-signup';

export const metadata: Metadata = {
  title: 'AI coding agent wait time: join the developer beta - Ateva',
  description:
    'Ateva shows one labelled sponsored card while your AI coding agent works in VS Code, Cursor or Claude Code. It never reads your code or prompts. Join the free developer beta.',
};

// Every claim here is already made on the FAQ, supported tools or privacy page.
const NOTES = [
  {
    title: 'Only during waits',
    body: 'A card is designed to appear while your agent works, never while you type or read code. Cards are off during the beta.',
  },
  {
    title: 'Where it runs',
    body: 'VS Code, Cursor, Windsurf and Cline through the extension. Claude Code and other terminal agents through the CLI.',
  },
  {
    title: 'What it never reads',
    body: 'Your code, prompts, completions, terminal output and file names.',
  },
  {
    title: 'Rewards',
    body: 'Off during the beta. If they launch, you get 60% of the qualifying bid for each verified impression.',
  },
];

const LINKS = [
  ['Supported tools', '/comparison'],
  ['Privacy policy', '/privacy'],
  ['FAQ', '/faq'],
] as const;

export default function DevelopersPage() {
  return (
    <div className="public-page min-h-screen bg-white">
      <SiteHeader />

      <main id="main-content" tabIndex={-1} className="px-8 py-16 lg:py-24">
        <div className="relative mx-auto grid max-w-[1240px] gap-14 lg:grid-cols-[.9fr_1.1fr] lg:items-start lg:gap-20">
          <div className="lg:pt-6">
            <h1 className="public-advertisers__title max-w-2xl font-serif font-normal leading-[1.05] tracking-[-0.04em] text-surface-950">
              Your AI agent is working. You’re waiting.
            </h1>
            <p className="mt-7 max-w-xl text-pretty text-[17px] leading-8 text-surface-600">
              Ateva is building one small, labelled sponsored card for that wait. The private beta
              tests how well we detect it.
            </p>

            <dl className="mt-10 border-y border-surface-200/80">
              {NOTES.map((note) => (
                <div
                  key={note.title}
                  className="grid gap-2 border-b border-surface-200/80 py-5 last:border-b-0 sm:grid-cols-[170px_1fr] sm:items-start sm:gap-4"
                >
                  <dt className="text-sm font-semibold text-surface-900">{note.title}</dt>
                  <dd className="m-0 text-[15px] leading-6 text-surface-600">{note.body}</dd>
                </div>
              ))}
            </dl>

            <div className="mt-10 flex flex-wrap gap-x-6 gap-y-3 text-sm">
              {LINKS.map(([label, href]) => (
                <Link
                  key={href}
                  href={href}
                  className="wl-link-u font-medium text-brand-700 underline underline-offset-[3px]"
                >
                  {label}
                </Link>
              ))}
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-[620px] lg:mx-0 lg:ml-auto">
            <section
              id="developer-waitlist"
              className="public-advertiser-form__surface relative p-6 sm:p-9"
            >
              <h2 className="mb-7 border-b border-surface-200/80 pb-6 font-serif text-3xl font-normal tracking-[-0.025em] text-surface-950 sm:text-4xl">
                Join the waitlist
              </h2>
              <WaitlistSignup audience="developer" />
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
