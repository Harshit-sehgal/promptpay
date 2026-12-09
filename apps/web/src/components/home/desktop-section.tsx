import Link from 'next/link';
import { Reveal } from '@/components/motion/reveal';
import { TrayDemo } from '@/components/tray-demo/tray-demo';

/* The desktop widget on the homepage: the same copy as /desktop and the
   working demo, with a link to the full rules. */
export function DesktopSection() {
  return (
    <section id="desktop" className="home-section" aria-labelledby="home-desktop-title">
      <div className="home-inner">
        <div className="bento bento--desktop">
          <Reveal className="bento__card bento__card--split">
            <div className="bento__text">
              <span className="section-pill">In design · not available yet</span>
              <h2 id="home-desktop-title">Ateva on your desktop</h2>
              <p className="home-lede">
                A small widget that sits beside your work: a focus timer, a to-do list and other
                tools you pick, with one clearly labelled sponsor card underneath. Try the demo.
              </p>
              <Link className="home-btn" href="/desktop">
                See the rules it keeps
              </Link>
            </div>
            <TrayDemo />
          </Reveal>
        </div>
      </div>
    </section>
  );
}
