export const COOKIE_CONSENT_STORAGE_KEY = 'wl_cookie_consent';

export type CookieConsentChoice = 'accepted' | 'declined';

export interface StoredCookieConsent {
  choice: CookieConsentChoice;
  at: string;
  version: string | null;
}

export function readStoredCookieConsent(
  storage?: Pick<Storage, 'getItem'>,
): StoredCookieConsent | null {
  let raw: string | null;
  try {
    // Blocked storage throws on access: read it as no stored choice.
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    raw = target?.getItem(COOKIE_CONSENT_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCookieConsent>;
    if (parsed.choice !== 'accepted' && parsed.choice !== 'declined') return null;
    return {
      choice: parsed.choice,
      at: typeof parsed.at === 'string' ? parsed.at : '',
      version: typeof parsed.version === 'string' ? parsed.version : null,
    };
  } catch {
    return null;
  }
}

export function writeStoredCookieConsent(
  choice: CookieConsentChoice,
  version: string | null,
  storage?: Pick<Storage, 'setItem'>,
): StoredCookieConsent {
  const value: StoredCookieConsent = { choice, at: new Date().toISOString(), version };
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    target?.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Blocked storage: the choice applies to this page and is asked again later.
  }
  return value;
}

export function hasCurrentMarketingConsent(
  requiredVersion: string,
  storage?: Pick<Storage, 'getItem'>,
): boolean {
  const stored = readStoredCookieConsent(storage);
  return stored?.choice === 'accepted' && stored.version === requiredVersion;
}
