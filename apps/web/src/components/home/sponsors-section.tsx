import { Megaphone, Timer } from 'lucide-react';
import Link from 'next/link';
import { Reveal } from '@/components/motion/reveal';

export function SponsorsSection() {
  return (
    <section id="sponsors" className="home-section">
      <div className="home-inner">
        <div className="bento bento--sponsors">
          <Reveal className="bento__card bento__card--split">
            <div className="bento__text">
              <span className="bento__icon" aria-hidden="true">
                <Megaphone />
              </span>
              <h2>Reach developers while their agent works.</h2>
              <p className="home-lede">
                One card per wait, clearly labelled, counted only once it has actually been on
                screen. Founding sponsors can join the waitlist now. Nothing is billed during the
                beta.
              </p>
              <Link className="home-btn" href="/advertisers">
                Join the sponsor waitlist
              </Link>
            </div>
            <div className="bento__visual bento__visual--ad">
              <div className="home-card">
                <strong>Tidewater CI</strong>
                2,000 free build minutes a month for open-source repos.
                <div className="home-card__row">
                  <span>Sponsored</span>
                  <span>
                    <Timer aria-hidden="true" /> on screen 5.2s
                  </span>
                </div>
              </div>
            </div>
          </Reveal>
          <Reveal className="bento__card bento__card--empty" delayIndex={1}>
            <div className="home-card">
              <strong>Your product</strong>
              One line, one link, one clear label.
              <div className="home-card__row">
                <span>Sponsored</span>
              </div>
            </div>
            <p className="bento__caption">Tidewater CI is an example sponsor.</p>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
