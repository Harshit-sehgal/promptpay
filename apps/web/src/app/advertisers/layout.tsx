import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Advertisers - Ateva',
  description:
    'Ateva shows one labelled sponsor card to developers while their AI coding agent works. Join the advertiser waitlist.',
};

export default function AdvertisersLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
