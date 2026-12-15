import '@/components/home/home.css';
import { CloseSection } from '@/components/home/close-section';
import { DesktopSection } from '@/components/home/desktop-section';
import { Hero } from '@/components/home/hero';
import { HomeHeader } from '@/components/home/home-header';
import { PrivacyLedger } from '@/components/home/privacy-ledger';
import { SponsorsSection } from '@/components/home/sponsors-section';
import { WaitTimeline } from '@/components/home/wait-timeline';

import { siteUrl } from './sitemap';

// Tells search engines the site's name and who runs it. Static, no user input.
const STRUCTURED_DATA = JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', name: 'Ateva', url: `${siteUrl()}/` },
    {
      '@type': 'Organization',
      name: 'Ateva',
      url: `${siteUrl()}/`,
      logo: `${siteUrl()}/favicon.svg`,
    },
  ],
});

export default function HomePage() {
  return (
    <div className="home-page">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }} />
      <HomeHeader />
      <main id="main-content" tabIndex={-1}>
        <Hero />
        <WaitTimeline />
        <PrivacyLedger />
        <DesktopSection />
        <SponsorsSection />
        <CloseSection />
      </main>
    </div>
  );
}
