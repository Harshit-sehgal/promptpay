'use client';

import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Waitlist signup form. The advertiser variant (default) lives on
 * `/advertisers` (LAUNCH_PLAN Phase 2 step 11); the developer variant asks only
 * for an email and consent and is stored with source `developers_page`.
 *
 * Submits to the API through the BFF proxy (allowlisted path
 * `/marketing/waitlist`). Client-side behaviour mirrors the feedback page
 * (A-078): a failed submit must NOT show the "recorded" success state and
 * must NOT discard the user's draft.
 *
 * The honeypot (`website`) is deliberately hidden from humans and visible to
 * bots; the server rejects any submission that fills it.
 */
type Audience = 'advertiser' | 'developer';

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

type Turnstile = {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};

let turnstileScript: Promise<Turnstile> | null = null;

/** Load Cloudflare Turnstile once per page, in explicit-render mode. */
function loadTurnstile(): Promise<Turnstile> {
  turnstileScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => {
      const ts = (window as unknown as { turnstile?: Turnstile }).turnstile;
      if (ts) resolve(ts);
      else reject(new Error('turnstile missing'));
    };
    script.onerror = () => {
      turnstileScript = null;
      reject(new Error('turnstile failed to load'));
    };
    document.head.appendChild(script);
  });
  return turnstileScript;
}

const COPY: Record<Audience, { form: string; consent: string; button: string; sent: string }> = {
  advertiser: {
    form: 'Advertiser waitlist signup',
    consent:
      'I agree to receive email updates about Ateva advertiser availability. I can opt out at any time.',
    button: 'Join the advertiser waitlist',
    sent: 'You\u2019re on the advertiser waitlist. We\u2019ll email you before advertising opens.',
  },
  developer: {
    form: 'Developer waitlist signup',
    consent: 'I agree to receive email updates about Ateva beta access. I can opt out at any time.',
    button: 'Join the developer waitlist',
    sent: 'You\u2019re on the waitlist. We\u2019ll email you when beta access opens.',
  },
};

export function WaitlistSignup({ audience = 'advertiser' }: { audience?: Audience }) {
  const id = useId();
  const copy = COPY[audience];
  const isDeveloper = audience === 'developer';
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [country, setCountry] = useState('');
  // Honeypot: hidden from people, filled by naive bots; sent so the server can refuse it.
  const [website, setWebsite] = useState('');
  const [consent, setConsent] = useState(false);
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [needsCheck, setNeedsCheck] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const turnstileRef = useRef<HTMLDivElement>(null);
  const turnstileTs = useRef<Turnstile | null>(null);
  const widgetId = useRef<string | null>(null);

  // Cloudflare Turnstile bot check, only when a site key is configured. The
  // widget lives inside the form, so it is rendered again after "Change email".
  useEffect(() => {
    const el = turnstileRef.current;
    if (!TURNSTILE_SITE_KEY || sent || !el) return;
    let cancelled = false;
    loadTurnstile()
      .then((ts) => {
        if (cancelled) return;
        turnstileTs.current = ts;
        widgetId.current = ts.render(el, {
          sitekey: TURNSTILE_SITE_KEY,
          callback: (token) => {
            setTurnstileToken(token);
            setNeedsCheck(false);
          },
          'expired-callback': () => setTurnstileToken(''),
          'error-callback': () => setTurnstileToken(''),
        });
      })
      .catch(() => {
        // The API refuses a missing token; the form says so on submit.
      });
    return () => {
      cancelled = true;
      if (widgetId.current) turnstileTs.current?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [sent]);

  // The form is replaced by the confirmation, so move focus there rather than
  // letting it fall back to the page body.
  useEffect(() => {
    if (sent) statusRef.current?.focus();
  }, [sent]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !consent) return;
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setNeedsCheck(true);
      return;
    }
    setSubmitting(true);
    setFailed(false);
    try {
      const attribution = readWaitlistAttribution();
      const res = await fetch('/api/marketing/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          company: company.trim() || undefined,
          // People type "us" as often as "US"; the API wants the code itself.
          country: country.trim().toUpperCase() || undefined,
          consent,
          ...(isDeveloper ? { audience } : {}),
          ...(website ? { website } : {}),
          ...(turnstileToken ? { turnstileToken } : {}),
          ...attribution,
        }),
      });
      if (!res.ok) throw new Error('waitlist submit failed');
      // One quiet confirmation in place of the form; no toast on top of it.
      setSent(true);
    } catch {
      setSent(false);
      setFailed(true);
    } finally {
      // A Turnstile token is single-use: get a fresh one for any next submit.
      setTurnstileToken('');
      if (widgetId.current) turnstileTs.current?.reset(widgetId.current);
      setSubmitting(false);
    }
  };

  if (sent) {
    return (
      <div
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className="bg-green-50 border border-green-200 rounded-2xl p-6 text-green-700 text-sm"
      >
        <p>{copy.sent}</p>
        <p className="mt-2 text-surface-700">
          We’ll write to <strong className="font-medium text-surface-900">{email.trim()}</strong>.{' '}
          {/* Forgiveness: a typo is fixed in place, with the draft kept. */}
          <button
            type="button"
            onClick={() => setSent(false)}
            className="font-medium underline underline-offset-2"
          >
            Change email
          </button>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" aria-label={copy.form}>
      <div>
        <label
          htmlFor={`${id}-email`}
          className="text-surface-700 text-sm font-medium mb-1.5 block"
        >
          {isDeveloper ? 'Email' : 'Work email'}
        </label>
        <input
          id={`${id}-email`}
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={isDeveloper ? 'you@example.com' : 'you@company.com'}
          autoComplete="email"
          spellCheck={false}
          className="w-full rounded-xl border border-surface-200 bg-white px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
        />
      </div>
      {!isDeveloper && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor={`${id}-company`}
              className="text-surface-700 text-sm font-medium mb-1.5 block"
            >
              Company <span className="text-surface-400">(optional)</span>
            </label>
            <input
              id={`${id}-company`}
              type="text"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Acme Inc."
              autoComplete="organization"
              className="w-full rounded-xl border border-surface-200 bg-white px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
            />
          </div>
          <div>
            <label
              htmlFor={`${id}-country`}
              className="text-surface-700 text-sm font-medium mb-1.5 block"
            >
              Country <span className="text-surface-400">(optional)</span>
            </label>
            <input
              id={`${id}-country`}
              type="text"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              placeholder="US"
              maxLength={2}
              autoComplete="off"
              aria-describedby={`${id}-country-hint`}
              className="w-full rounded-xl border border-surface-200 bg-white px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
            />
            <p id={`${id}-country-hint`} className="text-surface-400 text-xs mt-1">
              Two letters, for example US.
            </p>
          </div>
        </div>
      )}
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          required
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-surface-300 text-brand-500 focus:ring-brand-500"
        />
        <span className="text-surface-600 text-sm leading-relaxed">{copy.consent}</span>
      </label>
      {TURNSTILE_SITE_KEY && <div ref={turnstileRef} />}
      {needsCheck && (
        <p role="alert" className="text-sm text-red-600">
          Please complete the check above so we know you’re not a bot.
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-red-600">
          We could not add you just now. Please try again in a moment.
        </p>
      )}
      {/* Honeypot — hidden from humans, visible to bots. Server rejects if filled. */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor={`${id}-website`}>Website</label>
        <input
          id={`${id}-website`}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>
      <Button
        type="submit"
        variant="brand"
        size="lg"
        // Left enabled: the browser's required-field check then says what is
        // missing, where a greyed-out button would not say why.
        disabled={submitting}
        isLoading={submitting}
        className="w-full rounded-xl text-sm"
      >
        {submitting ? 'Adding you…' : copy.button}
      </Button>
    </form>
  );
}

function readWaitlistAttribution(): {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referrer?: string;
} {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  const tag = (key: string) => {
    const val = params.get(key)?.trim().slice(0, 100);
    return val || undefined;
  };
  let referrer: string | undefined;
  if (typeof document !== 'undefined' && document.referrer) {
    try {
      const parsed = new URL(document.referrer);
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.origin !== window.location.origin
      ) {
        referrer = `${parsed.origin}${parsed.pathname}`.slice(0, 200);
      }
    } catch {
      referrer = undefined;
    }
  }
  const utmSource = tag('utm_source');
  const utmMedium = tag('utm_medium');
  const utmCampaign = tag('utm_campaign');
  return {
    ...(utmSource ? { utmSource } : {}),
    ...(utmMedium ? { utmMedium } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    ...(referrer ? { referrer } : {}),
  };
}
