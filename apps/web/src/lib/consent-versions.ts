import api from '@/lib/api/client';

/**
 * Deduplicate `GET /consent/required-versions` across sibling components mounted on
 * the same page (`CookieConsent`, `ConsentRePrompt`, `SignupPage`, `PrivacyPage`,
 * `client-monitoring`).
 */
const TTL_MS = 60_000;

let inFlight: Promise<Record<string, string>> | null = null;
let cached: { at: number; versions: Record<string, string> } | null = null;

async function defaultFetcher(): Promise<Record<string, string>> {
  const res = await api.get<Record<string, string>>('/consent/required-versions');
  return res.data ?? {};
}

export async function getRequiredConsentVersions(
  fetcher: () => Promise<Record<string, string>> = defaultFetcher,
): Promise<Record<string, string>> {
  const isTest = process.env.NODE_ENV === 'test';
  const now = Date.now();
  if (!isTest && cached && now - cached.at < TTL_MS) {
    return cached.versions;
  }
  if (inFlight) return inFlight;

  inFlight = fetcher()
    .then((versions) => {
      if (!isTest && versions && Object.keys(versions).length > 0) {
        cached = { at: Date.now(), versions };
      }
      return versions;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

export function resetRequiredConsentVersionsCache(): void {
  inFlight = null;
  cached = null;
}
