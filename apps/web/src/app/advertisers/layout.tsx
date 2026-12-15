import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Advertise to developers using AI coding agents - Ateva',
  description:
    'Ateva shows one labelled sponsor card to developers while their AI coding agent works. Join the sponsor waitlist.',
};

export default function AdvertisersLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
