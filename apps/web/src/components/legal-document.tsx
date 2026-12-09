import type { ReactNode } from 'react';
import { SiteHeader } from '@/components/site-header';

/**
 * Shared chrome for the standalone legal documents (cookie policy, data
 * retention schedule, GDPR DPA).
 *
 * A-087: these three pages previously read their bodies from repo-root
 * `docs/legal/*.md` via `path.join(process.cwd(), 'docs', ...)` at request
 * time. During `next build` the cwd is `apps/web`, so the read always threw
 * ENOENT and a `try/catch` silently substituted the string
 * "Content unavailable." — which was then frozen into the prerendered HTML of
 * all three statically-generated routes. They were linked from the footer of
 * every page and had never rendered their real content in any build.
 *
 * The content now lives in the component tree: no filesystem access, nothing
 * to trace into a standalone/serverless bundle, and no silent fallback that
 * can degrade to an apology string. `/terms` and `/privacy` already worked
 * this way; this brings the remaining three in line.
 */
export function LegalDocument({
  title,
  lastUpdated,
  notice,
  children,
}: {
  title: string;
  /** As written in the source document: an ISO date or a month and year. */
  lastUpdated?: string;
  /** A plain lead paragraph, such as the private-beta caveat. */
  notice?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="public-page public-page--document min-h-screen bg-white">
      <SiteHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div>
          <h1 className="mb-5 text-[34px] font-semibold leading-[1.1] tracking-[-0.02em] text-surface-950 md:text-[40px]">
            {title}
          </h1>
          {lastUpdated && (
            <p className="text-sm text-surface-500">Last updated {formatLegalDate(lastUpdated)}</p>
          )}
          {notice && (
            <p className="mt-6 max-w-2xl text-base leading-7 text-surface-900">{notice}</p>
          )}
          <div className="legal-body mt-12 space-y-6 text-[15px] leading-7 text-surface-600">
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

function formatLegalDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** Section heading, matching the `/terms` and `/privacy` scale. */
export function LegalHeading({ children }: { children: ReactNode }) {
  return <h2 className="mb-3 mt-10 text-lg font-semibold text-surface-900">{children}</h2>;
}

/**
 * Horizontally scrollable table wrapper. The retention schedule and the DPA
 * legal-basis table are both wider than a phone viewport; without this the
 * page body itself scrolls sideways.
 *
 * The wrapper is focusable on purpose. A scrollable region that cannot take
 * focus is unreachable for anyone driving the page from a keyboard: they can
 * see that the table is cut off and have no way to scroll it. axe reports this
 * as `scrollable-region-focusable` (serious), and both legal pages were
 * shipping it.
 *
 * `tabIndex={0}` alone silences the rule, but a focus stop that announces
 * nothing is its own problem — so the region is named. `label` is required
 * rather than optional: `role="region"` without an accessible name is itself a
 * violation, and making it optional invites exactly that.
 */
export function LegalTable({
  head,
  rows,
  label,
}: {
  head: string[];
  rows: ReactNode[][];
  label: string;
}) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      <table className="legal-table w-full border-collapse text-left text-sm sm:min-w-[34rem]">
        <thead>
          <tr className="border-b border-surface-200">
            {head.map((cell) => (
              <th key={cell} scope="col" className="py-2 pr-4 font-semibold text-surface-900">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-b border-surface-100 align-top">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="py-2 pr-4">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
