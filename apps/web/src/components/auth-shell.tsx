import Link from 'next/link';
import type { ReactNode } from 'react';

import { BrandMark } from './brand-mark';
import { PageBackdrop } from './motion/page-backdrop';
import { PalettePicker } from './palette-picker';

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="auth-shell flex min-h-screen items-center justify-center px-4 py-8 sm:px-6 lg:px-8"
    >
      <PageBackdrop />
      <div className="auth-shell__frame grid w-full max-w-[1120px] overflow-hidden lg:grid-cols-[.9fr_1.1fr]">
        <aside className="auth-shell__aside relative hidden min-h-[720px] overflow-hidden p-12 lg:flex lg:flex-col lg:justify-between">
          <Link
            href="/"
            aria-label="Ateva home"
            className="relative inline-flex w-fit items-center gap-2.5 rounded-full"
          >
            <span className="auth-shell__mark grid h-9 w-9 place-items-center rounded-[10px]">
              <BrandMark size={21} />
            </span>
            <span className="brand-wordmark">ateva</span>
          </Link>

          <div className="relative my-14">
            <p className="max-w-md text-balance font-serif text-[44px] font-normal leading-[1.08] tracking-[-0.03em]">
              One small, labelled card while your agent works.
            </p>

            <p className="auth-shell__quiet mt-6 max-w-sm text-sm leading-6">
              No source code, prompts or terminal output leave your machine.
            </p>
          </div>

          <p className="auth-shell__quiet relative text-sm">Private beta. Rewards are off.</p>
        </aside>

        <div className="auth-shell__content relative flex min-h-[640px] flex-col items-center justify-start p-5 sm:p-10 lg:p-14">
          <div className="auth-shell__toolbar">
            <PalettePicker />
          </div>
          <Link
            href="/"
            aria-label="Ateva home"
            className="auth-shell__mobile-brand mb-8 inline-flex items-center gap-2.5 rounded-full lg:hidden"
          >
            <span className="auth-shell__mark grid h-9 w-9 place-items-center rounded-[10px]">
              <BrandMark size={21} />
            </span>
            <span className="brand-wordmark">ateva</span>
          </Link>
          <div className="w-full">{children}</div>
          <nav aria-label="Account support links" className="auth-shell__legal">
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/legal/cookie-policy">Cookie policy</Link>
          </nav>
        </div>
      </div>
    </main>
  );
}
