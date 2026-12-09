# Waitlist-only signup — design

Date: 2026-12-07. Status: approved by the owner's instruction ("let the users
join the waitlist for now, instead of making it ready for people and letting
everyone sign-in and use it directly"). Built under an autonomous `/goal` run,
so every call below marked **(agent call)** was made without a follow-up
interview and is open to change.

## Intent

The product is not ready for open self-service use. New visitors should join
the waitlist; only people the team lets in may create an account. Existing
accounts (admins, beta testers) keep working.

## Goals

- No new account can be created unless signups are open or the email was
  invited from the waitlist.
- The rule is enforced by the API, so no client (web, CLI, direct HTTP) can
  bypass it.
- Every signup entry point sends people to the waitlist instead.
- The team can let one person in without a deploy, and can reopen signups for
  everyone without a deploy.

## Non-goals

- Changing sign-in for existing accounts.
- A new admin screen. The People CRM already sets waitlist status.
- The Codex / desktop-app hook work (parked when this request arrived).

## Anti-goals

- Failing open: a database or cache outage, a missing setting, or a client
  bug must never let a stranger create an account.
- An account-existence oracle that the gate makes worse.

## Approaches considered

1. **Environment variable (`SIGNUP_MODE`) plus an env allowlist.** Simple, but
   every invite needs a redeploy. Rejected.
2. **Runtime switch plus a separate invite list in system settings.** No
   deploy, but a second list of emails to keep in sync with the waitlist.
   Rejected.
3. **Runtime switch plus the existing waitlist `invited` status (chosen,
   agent call).** `advertiser_waitlist.status` already has `invited` and
   `onboarded`, and admins already set it from the People CRM
   (`POST /admin/people/waitlist/:id/status`). Inviting is one click in an
   existing screen.

## Design

- **Switch:** runtime config `auth.signups.open`, boolean. Its default when
  unset comes from `AUTH_SIGNUPS_OPEN_DEFAULT` (default `false`). Test, CI,
  sandbox and staging stacks set it to `true` so their suites can create
  accounts. Config validation refuses `true` in production, and the gate
  re-checks the environment kind **(agent call)**. Flipped through the
  existing admin toggle endpoint.
- **Gate:** `SignupGateService.assertCanCreateAccount(email)` allows creation
  when the switch is on, or when a waitlist row with that normalized email has
  status `invited` or `onboarded`. Otherwise it throws `403` with
  `code: 'SIGNUPS_CLOSED'`.
- **Enforced in:** `AuthService.signUp` (before the existing-email check, so a
  closed gate answers the same for known and unknown emails) and the new-user
  branch of `AuthService.googleOAuth` (after the existing-account branches, so
  existing Google users still sign in).
- **Proving the inbox:** a Google signup moves the waitlist row
  `invited → onboarded` at once (Google verified the address). An invited
  email/password signup creates nothing: the API mails that inbox a signed
  24h link and answers `202 INVITE_EMAIL_SENT`. Only a signup that carries
  the link's token for the same email creates the account, already verified,
  and marks the invite `onboarded`; anything else is `400
INVITE_TOKEN_INVALID`. So knowing an invited address is not enough to claim
  it **(agent call: stateless signed link rather than a stored invite-token
  table; email uniqueness makes a used link inert)**. Marking is best-effort.
- **Public read:** the existing public `GET /auth/config` gains
  `signupMode: 'open' | 'waitlist'` (already proxied by the web BFF, so no new
  route) **(agent call)**. If the switch cannot be read it answers `waitlist`.
- **Web:** `/auth/signup` shows the waitlist form unless the policy says
  `open`; a "Have an invite?" control reveals the account form. If the policy
  fetch fails, the page treats the mode as `waitlist`. The homepage link under
  the waitlist reads "Have an invite? Create your account". A `SIGNUPS_CLOSED`
  error on signup or Google sign-in points to the waitlist.
- **CLI:** `ateva auth --signup` checks the mode first. In waitlist mode it
  asks whether the email was invited before asking for a password, and on
  `SIGNUPS_CLOSED` it prints the server's message and the waitlist URL.

## Found while testing

A concurrent duplicate signup returned `500` instead of `409`: with the
Prisma 7 pg driver adapter, a P2002 carries the violated columns in
`meta.driverAdapterError.cause.constraint.fields`, not `meta.target`.
`uniqueViolationIncludes` now reads both.

The global `HttpExceptionFilter` dropped `code` from every error body, so the
web and CLI could not see `SIGNUPS_CLOSED` in a real deployment. It now
forwards a constant-style `code`. Only `SIGNUPS_CLOSED` matches today; the
agent protocol's lowercase codes are still dropped, as before.

CI's "Boot API for E2E" step set no `AUTH_SIGNUPS_OPEN_DEFAULT`, so every
Playwright fixture signup would have returned `403`. It now sets `'true'`.

`.e2e/run-e2e-production.sh` passed `--url` to `prisma db execute`, which
Prisma 7 rejects. It now sets `DATABASE_URL` and `DIRECT_URL` (the config
prefers `DIRECT_URL`). The insert was run twice against a scratch database:
both runs exit 0 and leave one row.

## Left to the builder

Copy wording, component structure, and test layout.
