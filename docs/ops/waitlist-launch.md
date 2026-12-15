# Public waitlist launch

The one ordered list for opening the developer and sponsor waitlists to the
public. Written 2026-12-15 from live probes. Other docs hold the detail:
`contabo-api-deployment.md` (API host), `cloudflare-deploy.md` (Workers,
Turnstile, tunnel), `signup-waitlist-runbook.md` (inviting people).

## Where things stand (2026-12-15)

- **Web:** `https://ateva.vercel.app`, built from `main`. Its waitlist form
  already works end to end: a bad email gets the API's 400 through the BFF.
- **API:** `vnic1` over Tailscale Funnel, `environmentKind: staging`, code
  older than PR #185. It rejects `utmSource`, `ref` and `turnstileToken`, so
  the PR #185 web build in front of it turns every signup into a 400.
- **Contabo:** image for PR #185 built, env file missing, stack never started.
- **Email:** Resend test sender. Confirmations reach only the Resend account
  owner's address. Signups are still stored.
- **Domain:** none. `ateva.com`, `ateva.io` and `ateva.app` belong to others.
  `ateva.dev` and `getateva.com` had no registration record on 2026-12-15.
- **PR #185:** green, mergeable, no approval required by branch protection.

## Order

The API goes before the web, always. The API refuses fields it does not know,
and Vercel inlines `NEXT_PUBLIC_API_URL` at build time.

### Day 1: launchable (about 2 hours of owner time)

1. **Done 2026-12-15:** PR #185 carries everything and its API image is on
   Contabo. Check CI is green.
2. **Start the API on Contabo** from this branch's head
   (`contabo-api-deployment.md`, Cutover steps 1 to 4). Its entrypoint applies
   `20261213000000_hot_path_indexes`, `20261213010000_waitlist_attribution`,
   `20261214000000_waitlist_referrals` and `20261215000000_waitlist_funnel` to
   Supabase. All four are additive. Then make sure you can open Admin → People:
   sign in with your admin account, or create the first one with
   `pnpm bootstrap:admin` (it refuses if an admin exists), and turn on
   two-factor login, which admin changes need.
3. **Prove the new API accepts the new form.** Expect only "Email must be
   valid":

   ```bash
   curl -s -X POST https://ateva-api.169-58-38-226.sslip.io/api/v1/marketing/waitlist \
     -H 'content-type: application/json' \
     -d '{"email":"bad","audience":"developer","consent":true,"utmSource":"x","ref":"abcdef123456"}'
   ```

4. **Point Vercel at Contabo.** Set `NEXT_PUBLIC_API_URL` and
   `API_INTERNAL_URL` to `https://ateva-api.169-58-38-226.sslip.io/api/v1` for
   Production. Do not redeploy yet.
5. **Merge #185.** The production build picks up the new URLs and forms.
6. **Check the path:** `curl -s https://ateva.vercel.app/api/platform-health`
   must not say `unavailable`. Join both lists with two addresses you own. In
   Admin → People both rows show, and the first shows `Referrals: 1` if you
   joined the second through the first one's share link. Then send six quick
   bad-email posts from one network and one from another: only the first
   network should get 429. The limit is per visitor network (the BFF signs it),
   not site-wide.
7. **Stop the API on `vnic1`.** Two APIs on one database both run the crons.
8. **Turn on the bot check.** Add `ateva.vercel.app` to the Turnstile widget's
   hostnames. Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` on Vercel and redeploy. Then
   set `TURNSTILE_SECRET_KEY` on Contabo and `docker compose up -d api`. Join
   once more to prove it passes.
9. **Get a ping per signup without spending email quota.** Set
   `WAITLIST_NOTIFY_WEBHOOK_URL` to a Discord or Slack webhook. Leave
   `WAITLIST_NOTIFY_EMAIL` unset (see Email quota below).

You can share the link after step 8.

### Days 2 to 3: emails that arrive (about 1 hour, plus DNS wait)

10. **Buy the domain** at Cloudflare Registrar (sold at cost) so DNS is on
    Cloudflare from the start. Suggested: `ateva.dev`.
11. **Verify it in Resend** (it gives DNS records to add). Then set
    `EMAIL_DRIVER=resend`, `RESEND_API_KEY` and `EMAIL_FROM=hello@<domain>` on
    the API, and restart it.
12. **Point the domain at the web.** Either add it to the Vercel project, or
    finish the Workers move (`cloudflare-deploy.md`). Then set
    `NEXT_PUBLIC_WEB_URL`, `WEB_BASE_URL`, the Turnstile hostname and the Google
    OAuth origin to it.
13. **Give the API a name:** `api.<domain>` through a Cloudflare Tunnel
    (`cloudflare-deploy.md`) or a DNS record to the VM plus a Caddyfile host
    change. Update `API_BASE_URL`, `API_INTERNAL_URL` and `NEXT_PUBLIC_API_URL`.

14. **Tell Google about the domain.** Add it in Search Console as a Domain
    property (verified by a DNS record, no code needed) and submit
    `https://<domain>/sitemap.xml`. Do this after step 12, so the canonical
    URLs already name the domain. Redirect `ateva.vercel.app` to it.

Until step 11, people who join see the on-page confirmation and their share
link, but get no email. Nothing is lost: invites go out later from Admin →
People.

## Measuring what works

- **Links to post:** developers get `/developers?utm_source=<place>`, sponsors
  get `/advertisers?utm_source=<place>`. Use a different `utm_source` for each
  post. Each signup's source is in Admin → People (details and CSV).
- **Form funnel:** Admin → People shows how often the form was seen, started
  and joined in the last 30 days. Few seen: post more. Seen but not started:
  change the page. Started but not joined: the form or bot check is in the way.
- **Page visits:** Cloudflare Web Analytics, once
  `NEXT_PUBLIC_CF_WEB_ANALYTICS_TOKEN` is set. It counts only visitors who
  accept analytics cookies. Google Analytics is left out on purpose: the
  product's pitch is privacy.

## Gaps this list closes, and why

- **A free subdomain is fragile.** Some networks filter `*.vercel.app`. A
  corporate Fortinet filter on the owner's own network blocked it on
  2026-12-14, and Indian ISP problems with free hostnames are reported on the
  Vercel and Railway forums. An owned domain fixes that and is what Resend
  needs anyway.
- **Email quota.** Resend's free plan allows 100 emails a day and 3,000 a
  month. Each signup costs one confirmation, and one more if
  `WAITLIST_NOTIFY_EMAIL` is set. A good launch day passes 100 signups.
  Confirmations queue with a 72-hour lifetime, so a short burst catches up,
  but a sustained one needs the Pro plan. Use the webhook for operator alerts.
- **Growth loop.** Each signup now gets a share link (`/?ref=<code>`), shown on
  the success screen and in the developer confirmation email. Admin → People
  shows each row's referral count, and the CSV export includes it. The page
  does not promise anything for referrals. Promising earlier invites to people
  who refer others is an owner decision: it adds pull, and it also rewards
  throwaway addresses, so check counts before acting on them.
