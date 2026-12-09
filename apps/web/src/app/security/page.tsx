import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';

export default function SecurityPage() {
  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />

      {/* Main content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div className="mb-12 max-w-2xl">
          <h1 className="mb-4 font-serif text-4xl font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 md:text-[44px]">
            Security
          </h1>
          <p className="text-surface-600 text-base leading-7">
            How Ateva protects your account, the VS Code extension and the CLI.
          </p>
        </div>

        <div className="space-y-10">
          {/* Section 1 */}
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-surface-900 font-sans">
              Two-factor authentication
            </h2>
            <p className="text-surface-600 text-base leading-7">
              Ateva supports authenticator-app (TOTP) two-factor sign-in in the browser, the VS Code
              extension and the CLI. We recommend turning it on. Ateva can also require it before a
              payout is requested, once payouts open.
            </p>
          </section>

          {/* Section 2 */}
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-surface-900 font-sans">Encryption</h2>
            <p className="text-surface-600 text-base leading-7">
              Sensitive fields, such as authenticator secrets and integration tokens, are encrypted
              at rest with AES-256-GCM.
            </p>
          </section>

          {/* Section 3 */}
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-surface-900 font-sans">CLI credentials</h2>
            <p className="text-surface-600 text-base leading-7">
              The CLI keeps its session tokens in a folder only your user can open (mode{' '}
              <code>0700</code>), in files only your user can read or write (mode <code>0600</code>
              ), so other accounts on the machine can’t read them.
            </p>
          </section>

          {/* Section 4 */}
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-surface-900 font-sans">Sign-in</h2>
            <p className="text-surface-600 text-base leading-7">
              Sessions use short-lived access tokens and signed refresh tokens. Google and GitHub
              sign-ins are verified on our server.
            </p>
          </section>
        </div>

        <p className="mt-10 text-base leading-7 text-surface-600">
          To report a security issue, use the{' '}
          <Link href="/contact" className="font-medium text-brand-700 underline underline-offset-2">
            contact page
          </Link>
          .
        </p>
      </main>
    </div>
  );
}
