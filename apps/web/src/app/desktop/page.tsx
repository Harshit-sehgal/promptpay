import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';
import { TrayDemo } from '@/components/tray-demo/tray-demo';

/* The desktop widget policy, from the design draft
   (docs/superpowers/specs/2026-12-08-desktop-tray-widget-design.md). Only the
   rules that draft settles are stated here, plus the published 60% reward
   rate; its other open questions (first countries, first operating system)
   are not answered on this page, and the page says plainly that the widget is
   not available yet. */

export const metadata: Metadata = {
  title: 'Ateva on your desktop - Ateva',
  description:
    'A small desktop widget with tools you choose and one labelled sponsor card. In design: see how it is meant to work and try the demo.',
};

const RULES: { title: string; body: string }[] = [
  {
    title: 'One sponsor card, in a fixed slot',
    body: 'It never moves, never animates and never makes a sound. It changes at most every few minutes, and it is always labelled “Sponsored”.',
  },
  {
    title: 'A view counts only when you’re there',
    body: 'The card has to be on screen, your screen unlocked and awake, and you must have used your computer recently. Do Not Disturb pauses it.',
  },
  {
    title: 'Paid per qualified view, not per hour',
    body: 'Rewards are off during the private beta. If they launch, you would earn 60% of the qualifying bid for each qualified view, with a cap per hour.',
  },
  {
    title: 'It never watches what you do',
    body: 'Ateva asks your computer only how many seconds since your last input. It never reads your keys, window titles or screen.',
  },
  {
    title: 'Your tools stay on your device',
    body: 'Timer, to-do list and the other tools need no account and keep their data on your computer.',
  },
  {
    title: 'Starts at login only if you say so',
    body: 'The first run asks. Turning it off later takes one click, and the app stays listed in your system’s login items.',
  },
];

export default function DesktopPage() {
  return (
    <div className="public-page min-h-screen">
      <SiteHeader />
      <main id="main-content" tabIndex={-1} className="desktop-page">
        <section className="desktop-page__intro" aria-labelledby="desktop-title">
          <div>
            <p className="desktop-page__status">In design · not available yet</p>
            <h1 id="desktop-title" className="font-serif">
              Ateva on your desktop
            </h1>
            <p className="desktop-page__lede">
              A small widget that sits beside your work: a focus timer, a to-do list and other tools
              you pick, with one clearly labelled sponsor card underneath. Try the demo.
            </p>
            <p className="desktop-page__lede">
              Until the app ships, Ateva runs in VS Code and the command line.{' '}
              <Link href="/#how-it-works">See how that works</Link>.
            </p>
          </div>
          <TrayDemo />
        </section>

        <section className="desktop-page__rules" aria-labelledby="desktop-rules">
          <h2 id="desktop-rules" className="font-serif">
            The rules it keeps
          </h2>
          <dl>
            {RULES.map((rule) => (
              <div key={rule.title}>
                <dt>{rule.title}</dt>
                <dd>{rule.body}</dd>
              </div>
            ))}
          </dl>
          <p className="desktop-page__fine">
            What it would collect: idle seconds, view events and a device ID. Nothing else. Adults
            only, 18 and over. Earnings would depend on real sponsor demand, and rates change.
          </p>
        </section>
      </main>
    </div>
  );
}
