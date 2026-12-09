import { Check, Code2, FolderGit2, MessageSquare, SquareTerminal } from 'lucide-react';
import Link from 'next/link';
import { Reveal } from '@/components/motion/reveal';

const SENT = [
  'A wait started',
  'Which tool it was',
  'The card was shown',
  'For how long',
  'Your country (from the system locale)',
  'Session and device IDs',
];

const NEVER_SENT = [
  { icon: MessageSquare, label: 'Your prompts' },
  { icon: Code2, label: 'Your code' },
  { icon: SquareTerminal, label: 'Terminal output' },
  { icon: FolderGit2, label: 'File and repo names' },
];

export function PrivacyLedger() {
  return (
    <section id="privacy" className="home-section">
      <div className="home-inner">
        <div className="feature-frame">
          <div className="section-head">
            <span className="section-pill">Privacy</span>
            <Reveal as="h2">Here&apos;s everything we see.</Reveal>
            <p className="home-lede">
              Full detail, including consent and request IDs, is in the{' '}
              <Link href="/privacy">privacy policy</Link>.
            </p>
          </div>
          <div className="bento">
            <Reveal className="bento__card">
              <div className="bento__visual">
                <ul className="sent-list">
                  {SENT.map((item) => (
                    <li key={item}>
                      <Check aria-hidden="true" strokeWidth={3} />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <h3>Sent to Ateva</h3>
              <p>Enough to count a wait and a card, nothing about your work.</p>
            </Reveal>
            <Reveal className="bento__card bento__card--wide" delayIndex={1}>
              <div className="bento__visual">
                <ul className="never-list">
                  {NEVER_SENT.map(({ icon: Icon, label }) => (
                    <li key={label}>
                      <Icon aria-hidden="true" />
                      <s>{label}</s>
                    </li>
                  ))}
                </ul>
              </div>
              <h3>Never sent</h3>
              <p>
                Your prompts, code, terminal output and file and repo names stay on your machine.
              </p>
            </Reveal>
          </div>
        </div>
      </div>
    </section>
  );
}
