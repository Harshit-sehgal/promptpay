# Signup waitlist runbook

The private beta is waitlist-only. Visitors join the waitlist; an account can
be created only by an email an admin has invited, or by anyone while an
operator has opened signups. Existing accounts sign in as normal.

Design: `docs/superpowers/specs/2026-12-07-waitlist-only-signup-design.md`.

## How the gate decides

`SignupGateService` (`apps/api/src/auth/signup-gate.service.ts`) runs on every
new-account path (`POST /auth/signup` and the first Google sign-in). It allows
creation when either holds:

1. The runtime switch `auth.signups.open` is on.
2. The email has a waitlist row (`advertiser_waitlist`, both audiences) with
   status `invited` or `onboarded`.

Otherwise the API answers `403` with `code: "SIGNUPS_CLOSED"`. Any failure to
read the switch or the waitlist refuses creation.

The switch defaults to off. `AUTH_SIGNUPS_OPEN_DEFAULT=true` turns the default
on for test, CI, sandbox and staging stacks only; config validation refuses it
in production, and the gate re-checks the environment kind.

## Let one person in

1. Open **Admin → People** (waitlist tab) or **Admin → Waitlist** and find the email.
2. Set its status to **Invited** (`POST /admin/people/waitlist/:id/status`).
3. Tell the person to sign up with that exact email (case and surrounding
   spaces do not matter). Email signup and Google sign-in both work.
4. The row moves to **Onboarded** on its own. With Google sign-in that is
   immediate. With email and password, the signup form answers "Check your
   inbox": we email a link valid for 24 hours, and the account is created
   only from that link, so only the invited inbox can use the invite. If the
   link expired, signing up again sends a fresh one.

If an invitee says the link never arrived: they can sign in with Google
instead (no link needed), or sign up again with the same email to get a
fresh link. Check spam first, then the email queue and the Resend dashboard
for a bounce. Production refuses the console mail driver, so the link always
goes through Resend.

To withdraw an unused invite, set the status back to **Pending** or
**Declined**. An account already created is not affected.

## Open or close signups for everyone

The switch is a runtime setting; no deploy or restart is needed.

```bash
# Open. $ADMIN_TOKEN is an admin access token that has passed MFA step-up,
# which every admin write requires.
curl -X POST "$API/api/v1/admin/settings/auth/signups.open/toggle" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"enabled": true, "reason": "general availability"}'

# Close again
curl -X POST "$API/api/v1/admin/settings/auth/signups.open/toggle" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"enabled": false, "reason": "back to waitlist"}'
```

Every change is audited (`update_system_setting`). Other API instances pick it
up through the Redis invalidation channel, or within the runtime-config cache
TTL if Redis is down.

## Check what visitors see

- `GET /api/v1/auth/config` returns `signupMode: "waitlist"` or `"open"`.
- `/auth/signup` shows the waitlist form unless the mode is `open`; invited
  people use **I have an invite** to reach the account form.
- `ateva auth --signup` says the beta is invite-only and asks whether the
  email was invited before asking for a password.
