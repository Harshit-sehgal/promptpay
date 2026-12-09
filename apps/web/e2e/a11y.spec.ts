import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

import { PALETTE_STORAGE_KEY, PALETTES } from '../src/lib/palette';

/**
 * Accessibility smoke tests (WCAG 2.1 AA).
 *
 * Scans the key public pages with axe-core for violations of the WCAG 2.1 AA
 * standard: color contrast, missing labels, heading hierarchy, ARIA
 * correctness, keyboard-focusable controls, etc. Serious and critical
 * violations fail CI; lower-impact findings remain visible as test annotations.
 *
 * We scan the public (unauthenticated) pages because they are the entry point
 * for every visitor and carry the highest a11y liability. Authenticated pages
 * are covered by the component-level vitest suites + the smoke E2E.
 *
 * EVERY public page must be listed. This was a subset of 13 while 8 public
 * pages — including all three /legal/* documents and the two policy pages —
 * had shipped without ever being added. Legal and policy text is precisely
 * where an accessibility failure matters most, since it is the content a
 * screen-reader user is most likely to need. `a11y-coverage.test.ts` derives
 * the expected set from the filesystem and fails if a public route is missing
 * here, so the list cannot silently fall behind again.
 */

const PAGES = [
  '/',
  '/pricing',
  '/advertisers',
  '/privacy',
  '/terms',
  '/comparison',
  '/contact',
  '/feedback',
  '/security',
  '/desktop',
  '/status',
  '/faq',
  '/manifesto',
  '/changelog',
  '/payout-policy',
  '/advertiser-policy',
  '/legal/cookie-policy',
  '/legal/data-retention',
  '/legal/gdpr-dpa',
  '/auth/login',
  '/auth/signup',
  '/auth/forgot-password',
  '/auth/reset-password?token=accessibility-check',
  '/auth/verify-email?token=accessibility-check',
];

test.beforeEach(async ({ page }) => {
  // The landing page uses scroll reveals that begin at opacity 0. Analyze the
  // stable reduced-motion rendering so axe checks final contrast values rather
  // than an in-flight animation frame.
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

/** Fails on any serious or critical axe violation; lower-impact findings become annotations. */
async function assertNoBlockingViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();

  // Axe still evaluates every selected WCAG rule. Lower-impact findings are
  // reported as annotations rather than being hidden through rule suppression.
  const blocking = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  const advisory = results.violations.filter(
    (v) => v.impact !== 'critical' && v.impact !== 'serious',
  );

  for (const violation of advisory) {
    test.info().annotations.push({
      type: `a11y-${violation.impact ?? 'unknown'}`,
      description: `${violation.id}: ${violation.help} (${violation.nodes.length} node(s))`,
    });
  }

  if (blocking.length > 0) {
    // Name the offending ELEMENTS, not just the rule. The previous message
    // reported "color-contrast (serious) - 2 node(s)" and nothing else, which
    // is not enough to fix anything: the first guess at the culprit
    // (`text-surface-500`) turned out to measure 4.74:1 and pass. axe already
    // knows the selector and the measured ratio — printing them turns a
    // guessing game into a one-line fix.
    const summary = blocking
      .map((v) => {
        const nodes = v.nodes
          .map(
            (n) =>
              `      → ${n.target.join(' ')}\n        ${n.failureSummary?.replace(/\n/g, '\n        ') ?? ''}`,
          )
          .join('\n');
        return `${v.id} (${v.impact}): ${v.help} - ${v.nodes.length} node(s)\n${nodes}`;
      })
      .join('\n  ');
    throw new Error(`${blocking.length} blocking a11y violation(s) on ${label}:\n  ${summary}`);
  }
}

for (const path of PAGES) {
  test(`${path} has no serious or critical WCAG 2.1 AA violations`, async ({ page }) => {
    await page.goto(path, { waitUntil: 'domcontentloaded' });

    // Public pages intentionally make background health/consent requests, and
    // /status polls every 15 seconds. `networkidle` therefore describes neither
    // visual readiness nor accessibility readiness and can consume the entire
    // test timeout before axe runs. The page-local main landmark is the stable
    // rendered contract every route below already has to satisfy.
    const main = page.locator('main#main-content');
    await expect(main).toHaveCount(1);
    await expect(main).toBeVisible();

    await assertNoBlockingViolations(page, path);

    await expect(main).toHaveCount(1);
  });
}

for (const { id } of PALETTES) {
  for (const path of ['/', '/desktop', '/legal/data-retention', '/pricing']) {
    test(`every palette passes axe: ${id} on ${path}`, async ({ page }) => {
      await page.addInitScript(([key, palette]) => window.localStorage.setItem(key, palette), [
        PALETTE_STORAGE_KEY,
        id,
      ] as const);
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      // The palette is applied before first paint; also let any colour
      // transition settle so axe never samples a frame between two palettes.
      await expect(page.locator('html')).toHaveAttribute('data-palette', id);
      await expect(page.locator('main#main-content')).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
      await assertNoBlockingViolations(page, `${path} (${id})`);
    });
  }
}

test('pages have a lang attribute on <html>', async ({ page }) => {
  await page.goto('/');
  const lang = await page.getAttribute('html', 'lang');
  expect(lang).toBeTruthy();
});

test('skip link bypasses navigation and enters the page-local main landmark', async ({ page }) => {
  await page.goto('/');

  const skipLink = page.getByRole('link', { name: 'Skip to main content' });
  const main = page.locator('main#main-content');
  await expect(main).toHaveCount(1);
  await expect
    .poll(() =>
      page
        .locator('nav, main#main-content')
        .evaluateAll((elements) => elements.slice(0, 2).map((element) => element.tagName)),
    )
    .toEqual(['NAV', 'MAIN']);

  await page.keyboard.press('Tab');
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeInViewport();

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main-content$/);
  await expect(main).toBeFocused();

  await page.keyboard.press('Tab');
  await expect(main.getByRole('link').first()).toBeFocused();
});
