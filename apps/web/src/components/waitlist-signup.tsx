'use client';

import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Waitlist signup form for both lists. A switch at the top moves between the
 * developer list (email and consent, stored as `developers_page`) and the
 * sponsor list (adds company and country, stored as `advertisers_page`). The
 * `audience` prop only picks where it starts; `?waitlist=sponsor|developer`
 * in a shared link overrides it.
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

type Copy = {
  switchLabel: string;
  blurb: string;
  form: string;
  consent: string;
  button: string;
  sent: string;
  already: string;
};

const COPY: Record<Audience, Copy> = {
  developer: {
    switchLabel: 'Developer',
    blurb: 'Free private beta for VS Code. We’ll email you when your access is ready.',
    form: 'Developer waitlist signup',
    consent: 'I agree to receive email updates about Ateva beta access. I can opt out at any time.',
    button: 'Join the developer waitlist',
    sent: 'You’re on the developer waitlist. We’ll email you when beta access opens.',
    already: 'You’re already on the developer waitlist. We’ll email you when beta access opens.',
  },
  advertiser: {
    switchLabel: 'Sponsor',
    blurb: 'Reach developers while their agent works. Nothing is billed during the beta.',
    form: 'Sponsor waitlist signup',
    consent:
      'I agree to receive email updates about Ateva advertiser availability. I can opt out at any time.',
    button: 'Join the sponsor waitlist',
    sent: 'You’re on the sponsor waitlist. We’ll email you before advertising opens.',
    already: 'You’re already on the sponsor waitlist. We’ll email you before advertising opens.',
  },
};

const OTHER: Record<Audience, Audience> = { developer: 'advertiser', advertiser: 'developer' };

/** A shared link can open the form on one list: `?waitlist=sponsor` or `?waitlist=developer`. */
function audienceFromUrl(): Audience | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('waitlist')?.toLowerCase();
  if (value === 'developer') return 'developer';
  if (value === 'sponsor' || value === 'advertiser') return 'advertiser';
  return null;
}

/** What to tell the person when the API refuses, by status. */
function failureMessage(status: number | undefined): string {
  if (status === 429)
    return 'Too many tries from this connection. Please wait a minute and try again.';
  if (status === 400)
    return 'Please check your email address and complete the check, then try again.';
  return 'We could not add you just now. Please try again in a moment.';
}

/**
 * Count a form step once per browser tab, with no identifier. `sendBeacon`
 * never blocks or fails the form, and an API that lacks the route is ignored.
 */
function countStep(step: 'view' | 'start', audience: Audience): void {
  try {
    const key = `ateva-waitlist-${step}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    navigator.sendBeacon?.(
      '/api/marketing/waitlist/event',
      new Blob([JSON.stringify({ step, audience })], { type: 'application/json' }),
    );
  } catch {
    // Storage blocked: skip the count.
  }
}

export function WaitlistSignup({
  audience: initialAudience = 'advertiser',
}: {
  audience?: Audience;
}) {
  const id = useId();
  const [audience, setAudience] = useState<Audience>(initialAudience);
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
  const [failure, setFailure] = useState<string | null>(null);
  const [alreadyOnList, setAlreadyOnList] = useState(false);
  const [referralCode, setReferralCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [needsCheck, setNeedsCheck] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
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

  // A shared link may name the other list. Read it after mount so the server
  // render and the first client render agree.
  useEffect(() => {
    const fromUrl = audienceFromUrl();
    if (fromUrl) setAudience(fromUrl);
    rememberLandingParams();
  }, []);

  // The form sits far down the homepage, so count it when it is on screen.
  useEffect(() => {
    const el = formRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      countStep('view', audienceFromUrl() ?? initialAudience);
      observer.disconnect();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [initialAudience]);

  /** Change list. The consent text differs per list, so the tick must be given again. */
  const switchTo = (next: Audience) => {
    if (next === audience) return;
    setAudience(next);
    setConsent(false);
    setFailure(null);
    setNeedsCheck(false);
  };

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
    setFailure(null);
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
          audience,
          ...(website ? { website } : {}),
          ...(turnstileToken ? { turnstileToken } : {}),
          ...attribution,
        }),
      });
      if (!res.ok) {
        setFailure(failureMessage(res.status));
        return;
      }
      let body: { alreadySignedUp?: boolean; referralCode?: string } = {};
      try {
        body = (await res.json()) as { alreadySignedUp?: boolean; referralCode?: string };
      } catch {
        // A success without a readable body is still a success.
      }
      setAlreadyOnList(body.alreadySignedUp === true);
      setReferralCode(
        typeof body.referralCode === 'string' && REF_PATTERN.test(body.referralCode)
          ? body.referralCode
          : '',
      );
      setCopied(false);
      // One quiet confirmation in place of the form; no toast on top of it.
      setSent(true);
    } catch {
      setFailure(failureMessage(undefined));
    } finally {
      // A Turnstile token is single-use: get a fresh one for any next submit.
      setTurnstileToken('');
      if (widgetId.current) turnstileTs.current?.reset(widgetId.current);
      setSubmitting(false);
    }
  };

  if (sent) {
    const shareUrl = referralCode
      ? `${window.location.origin}/?ref=${encodeURIComponent(referralCode)}`
      : '';
    return (
      <div
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className="bg-green-50 border border-green-200 rounded-2xl p-6 text-green-700 text-sm"
      >
        <p>{alreadyOnList ? copy.already : copy.sent}</p>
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
        <p className="mt-2 text-surface-700">
          {/* One email can be on both lists; the API marks it as both. */}
          <button
            type="button"
            onClick={() => {
              switchTo(OTHER[audience]);
              setSent(false);
            }}
            className="font-medium underline underline-offset-2"
          >
            {COPY[OTHER[audience]].button} too
          </button>
        </p>
        {shareUrl && (
          <div className="mt-4 border-t border-green-200 pt-4 text-surface-700">
            <p>
              Know developers who wait on AI agents? Share your link. Everyone who joins through it
              is counted for you.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="break-all rounded-lg bg-white px-2 py-1 text-surface-900">
                {shareUrl}
              </code>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl).then(
                    () => setCopied(true),
                    () => setCopied(false),
                  );
                }}
                className="font-medium underline underline-offset-2"
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
              <a
                href={`https://x.com/intent/post?text=${encodeURIComponent(
                  'Ateva: one labelled sponsored card while your AI coding agent works. The waitlist is open.',
                )}&url=${encodeURIComponent(shareUrl)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-2"
              >
                Post on X
              </a>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      onInput={() => countStep('start', audience)}
      className="space-y-4"
      aria-label={copy.form}
    >
      <fieldset>
        <legend className="text-surface-700 text-sm font-medium mb-1.5">I’m joining as</legend>
        <div className="grid grid-cols-2 gap-1 rounded-xl border border-surface-200 p-1">
          {(['developer', 'advertiser'] as const).map((option) => (
            <label
              key={option}
              className={`cursor-pointer rounded-lg px-3 py-2 text-center text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-brand-500/40 ${
                audience === option
                  ? 'bg-[var(--happy-accent)] text-[var(--on-happy-accent)] shadow-sm'
                  : 'text-surface-700 hover:bg-surface-200/40'
              }`}
            >
              <input
                type="radio"
                name={`${id}-audience`}
                value={option}
                checked={audience === option}
                onChange={() => switchTo(option)}
                className="sr-only"
              />
              {COPY[option].switchLabel}
            </label>
          ))}
        </div>
        <p className="text-surface-500 text-xs mt-2" aria-live="polite">
          {copy.blurb}
        </p>
      </fieldset>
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
      {failure && (
        <p role="alert" className="text-sm text-red-600">
          {failure}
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

const LANDING_KEYS = ['ref', 'utm_source', 'utm_medium', 'utm_campaign'];
const LANDING_STORE = 'ateva-waitlist-landing';

/** The landing URL's share code and UTM tags, if it had any. */
function currentLandingParams(): URLSearchParams | null {
  const params = new URLSearchParams(window.location.search);
  return LANDING_KEYS.some((key) => params.has(key)) ? params : null;
}

/**
 * Keep them for this tab: the hero's "Join the waitlist" link goes to
 * `/#waitlist`, which drops the query string before the form is submitted.
 */
function rememberLandingParams(): void {
  const params = currentLandingParams();
  if (!params) return;
  try {
    sessionStorage.setItem(LANDING_STORE, params.toString());
  } catch {
    // Storage blocked: the current URL still works when it has the params.
  }
}

function landingParams(): URLSearchParams {
  const current = currentLandingParams();
  if (current) return current;
  try {
    return new URLSearchParams(sessionStorage.getItem(LANDING_STORE) ?? '');
  } catch {
    return new URLSearchParams();
  }
}

/** Same shape the API accepts; anything else is dropped so a mangled link cannot fail the signup. */
const REF_PATTERN = /^[\w-]{6,32}$/;

function readWaitlistAttribution(): {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referrer?: string;
  ref?: string;
} {
  if (typeof window === 'undefined') return {};
  const params = landingParams();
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
  const ref = params.get('ref')?.trim();
  return {
    ...(ref && REF_PATTERN.test(ref) ? { ref } : {}),
    ...(utmSource ? { utmSource } : {}),
    ...(utmMedium ? { utmMedium } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    ...(referrer ? { referrer } : {}),
  };
}
