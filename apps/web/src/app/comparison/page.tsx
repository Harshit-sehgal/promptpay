import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';

export const metadata: Metadata = {
  title: 'Supported AI coding tools: VS Code, Cursor, Claude Code - Ateva',
  description: 'The AI coding tools Ateva works with in the private beta, and what is planned.',
};

// A-033: Cursor, Windsurf and Cline run the same Ateva VS Code extension, and
// Claude Code and any terminal run the same CLI. The page says so plainly
// instead of listing six "Live" tools as if they were six integrations.
// The earlier "How we compare" table made unverified claims about other ad
// platforms and was removed.
const CLIENTS = [
  {
    name: 'VS Code extension',
    tools: 'VS Code, Cursor, Windsurf and Cline',
    quietMode: true,
  },
  {
    name: 'CLI',
    tools: 'Claude Code and other terminal agents, except those listed below',
    quietMode: false,
  },
];

const PLANNED = ['Aider', 'Codex CLI'];

const ROWS: { label: string; value: (c: (typeof CLIENTS)[number]) => string }[] = [
  { label: 'Wait-state detection', value: () => 'Yes' },
  { label: 'Beta telemetry (not billed)', value: () => 'Yes' },
  { label: 'Quiet mode scheduling', value: (c) => (c.quietMode ? 'Yes' : 'Not yet') },
  { label: 'Sponsored cards', value: () => 'Planned' },
  { label: 'Verified rewards', value: () => 'Planned' },
];

export default function ComparisonPage() {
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
            Supported tools
          </h1>
          <p className="text-surface-600 text-base leading-7">
            Ateva runs as a VS Code extension and as a command-line tool.
          </p>
        </div>

        <section aria-labelledby="supported-tools">
          <h2 id="supported-tools" className="sr-only">
            Clients
          </h2>
          <ul className="tool-list">
            {CLIENTS.map((c) => (
              <li key={c.name}>
                <span className="font-medium text-surface-900">{c.name}</span>
                <span className="text-surface-600">{c.tools}</span>
              </li>
            ))}
            <li>
              <span className="font-medium text-surface-900">Not yet supported</span>
              <span className="text-surface-600">{PLANNED.join(' and ')}</span>
            </li>
          </ul>
        </section>

        <section aria-labelledby="what-each-does" className="mt-16">
          <h2
            id="what-each-does"
            className="text-[22px] font-semibold leading-[1.15] tracking-[-0.01em] text-surface-900 mb-3"
          >
            What each client does
          </h2>
          <table className="tool-table w-full table-fixed text-left text-[15px]">
            <thead>
              <tr>
                <th scope="col" className="w-[40%]">
                  <span className="sr-only">Feature</span>
                </th>
                {CLIENTS.map((c) => (
                  <th key={c.name} scope="col" className="w-[30%]">
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  {CLIENTS.map((c) => (
                    <td key={c.name}>{row.value(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <p className="mt-16 text-base text-surface-600">
          Ateva is in private beta.{' '}
          <Link
            href="/#waitlist"
            className="font-medium text-brand-700 underline underline-offset-2"
          >
            Join the waitlist
          </Link>
          .
        </p>
      </main>
    </div>
  );
}
