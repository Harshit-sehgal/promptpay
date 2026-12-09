import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';

export default function NotFound() {
  return (
    <div className="public-page min-h-screen">
      <SiteHeader />
      <main className="flex min-h-[70vh] items-center justify-center px-6 py-24">
        <div className="text-center">
          <p className="mb-3 text-sm font-medium tabular-nums text-[var(--quiet)]">Error 404</p>
          <h1 className="mb-3 text-4xl text-[var(--ink)] sm:text-5xl">Page not found</h1>
          <p className="mx-auto mb-8 max-w-sm text-[var(--copy)]">
            The page you’re looking for doesn’t exist or has been moved.
          </p>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-full bg-[var(--happy-accent)] px-6 text-sm font-medium text-[var(--on-happy-accent)] transition-opacity hover:opacity-90"
          >
            Back to home
          </Link>
        </div>
      </main>
    </div>
  );
}
