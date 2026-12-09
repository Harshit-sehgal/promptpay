# Developer waitlist — design (short)

Approved 2026-12-03.

## Intent

Right now the one goal is to record who is interested: businesses and
developers. Businesses already have an email-first waitlist on `/advertisers`.
Developers only have full account signup (strong password, age and terms
checkboxes), which is too much to ask of someone who is only curious. Add an
email-only developer waitlist so interest is captured with the least friction.

## Goals / non-goals

- Goal: a developer can leave an email plus marketing consent from the homepage.
- Goal: the operator sees developer signups in `/admin/people` next to business
  signups and can tell them apart.
- Non-goal: changing account signup, invites, or emails sent to the list.
- Anti-goal: a database migration, or a second copy of the waitlist machinery.

## Approaches considered

1. **Reuse `advertiser_waitlist`, `source = 'developers_page'`** — chosen. No
   migration; admin list, tags, notes, CSV export and the erasure script work
   unchanged. Trade-off: one row per email, so a person who joins as a
   developer and later as a business keeps the first entry.
2. Add an `audience` column with a composite unique key — clearer data, but a
   migration plus erasure-script and admin-filter changes.
3. A separate developer table — duplicates every path.

## Design

- API: `CreateWaitlistDto` takes optional `audience: 'advertiser' | 'developer'`
  (default `advertiser`). The service stores `source` as `advertisers_page` or
  `developers_page`, and the audit `afterSnap.source` follows. Honeypot,
  consent, idempotency and the 5/min throttle are unchanged. The consent error
  no longer names the advertiser list.
- Web: `WaitlistSignup` takes an `audience` prop. The developer variant asks only
  for email and consent, with its own consent text, button and success message.
- Homepage: signed-out "Join beta" / "Join the beta" actions point to `/#waitlist`;
  the close section holds the developer form, with a secondary "create an
  account" link for people who want to try the beta now. Signed-in visitors
  keep the dashboard action.
- Admin: the existing Source column shows "developers page" vs "advertisers page".

## Left to the builder

Exact copy and spacing of the developer form inside the homepage close panel.
