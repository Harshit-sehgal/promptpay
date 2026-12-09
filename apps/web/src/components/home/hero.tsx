'use client';

import { Check, Code2, MessageSquare, SquareTerminal, Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BrandMark } from '@/components/brand-mark';

import { clockFrame, SSR_CLOSE_SECOND, SSR_HERO_SECOND } from './clock';
import { HomeAction } from './home-action';

/* Returns a tick that starts at `startAt` (what the server rendered) and
   advances once a second after mount. It stops while the tab is hidden and
   carries on from the same tick when it comes back, with no catch-up. */
export function useClock(startAt: number): number {
  const [tick, setTick] = useState(startAt);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      timer ??= setInterval(() => setTick((value) => value + 1), 1000);
    };
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const onVisibilityChange = () => (document.visibilityState === 'hidden' ? stop() : start());

    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return tick;
}

/* The live timer chip inside a headline. A ticking heading would be
   re-announced every second, so assistive tech reads a static phrase instead. */
function ClockChip({ label }: { label: string }) {
  return (
    <>
      <span className="home-clock" aria-hidden="true">
        {label}
      </span>
      <span className="sr-only">a few seconds</span>
    </>
  );
}

export function Hero() {
  const frame = clockFrame(useClock(SSR_HERO_SECOND));

  return (
    <section className="home-hero">
      <div className="hero-canvas">
        {/* The objects around the headline repeat what the sections below say,
            so they stay out of the accessibility tree. */}
        <div className="hero-backdrop" aria-hidden="true">
          <div className="hero-note">
            <span className="hero-note__pin" />
            Nothing you type is sent. Not your prompts, not your code.
          </div>
          <div className="hero-tile hero-tile--check">
            <Check strokeWidth={3} />
          </div>

          <div className="hero-folder hero-folder--sponsor">
            {/* Inside the folder so it stays on the folder's corner at every width. */}
            <div className="hero-tile hero-tile--timer">
              <Timer />
            </div>
            <p className="hero-folder__title">Sponsored</p>
            <div className="hero-ad">
              <strong>Tidewater CI</strong>
              2,000 free build minutes a month for open-source repos.
              <span className="hero-ad__time">
                <Timer /> on screen 5.2s
              </span>
            </div>
          </div>

          <div className="hero-folder hero-folder--agent">
            <p className="hero-folder__title">Your agent</p>
            <div className="hero-row">
              <span className="hero-row__badge">›</span>
              fix the flaky checkout test
            </div>
            <div className="hero-row hero-row--status">
              <span className={`hero-row__badge${frame.done ? ' is-done' : ''}`}>
                {frame.done ? '✓' : '…'}
              </span>
              {frame.status}
            </div>
          </div>

          <div className="hero-folder hero-folder--never">
            <p className="hero-folder__title">Never sent</p>
            <div className="hero-icons">
              <span>
                <MessageSquare />
              </span>
              <span>
                <Code2 />
              </span>
              <span>
                <SquareTerminal />
              </span>
            </div>
          </div>
        </div>

        <div className="hero-copy">
          <span className="hero-mark" aria-hidden="true">
            <BrandMark size={52} />
          </span>
          <h1 className="hero-title">
            Your agent has been working <span className="hero-title__quiet">for</span>{' '}
            <ClockChip label={frame.label} />
            <span className="hero-title__quiet">.</span>
          </h1>
          <p className="hero-lede">
            Ateva shows one small, clearly labelled sponsored card while your AI coding agent works,
            and nothing while you type or read code.
          </p>
          <div className="hero-actions">
            <HomeAction placement="hero" />
          </div>
        </div>
      </div>
    </section>
  );
}

/* The closing headline's timer: the same clock, two seconds ahead of the hero
   as in the server render. */
export function CloseClock() {
  return <ClockChip label={clockFrame(useClock(SSR_CLOSE_SECOND)).label} />;
}
