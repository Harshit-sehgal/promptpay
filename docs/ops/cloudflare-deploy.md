# Cloudflare deploy (web on Workers, API through a Tunnel)

The web app (`apps/web`) runs as the Cloudflare Worker `ateva-web`, built with
the OpenNext adapter (`@opennextjs/cloudflare`). The API stays on the OCI host
and is reached through a Cloudflare Tunnel once the domain is on Cloudflare.
Until then the API keeps its Tailscale Funnel URL
(`docs/ops/oci-api-deployment.md`).

Keep the Vercel project running for now. The CLI's production origin is
`https://ateva.vercel.app/api/v1` (`apps/cli/src/lib/api-client.ts`), so
installed clients depend on it until a client release points them at the new
domain.

## Public waitlist launch: do these in order

**Superseded 2026-12-15 by `waitlist-launch.md`**, which puts the API on
Contabo and keeps the web on Vercel for launch day. The list below is the
Workers-first variant and still names the old OCI host.

The order matters. The API rejects fields it does not know
(`forbidNonWhitelisted`), and the new waitlist forms send `utm*`, `referrer`
and `turnstileToken`. A new web build in front of the old API turns every
signup into a 400.

1. Merge #185, then #186, into `main`.
2. Release the API from `main` on the OCI host (`docs/ops/oci-api-deployment.md`).
   The image applies the new migrations on start, including
   `20261213010000_waitlist_attribution`. Leave `TURNSTILE_SECRET_KEY` unset for
   now. Check that `POST /api/v1/marketing/waitlist` with a `utmSource` field
   gives 400 for a bad email, not "property utmSource should not exist".
3. Create the admin account and turn on two-factor login (`bootstrap:admin`),
   so Admin → People is ready before anyone signs up.
4. Do the one-time setup below (Turnstile, Web Analytics, Worker secrets,
   GitHub environment), then run the deploy workflow.
5. Open the `*.workers.dev` URL. Join both waitlists with real addresses you
   own, then check that both rows appear in Admin → People.
6. Set `TURNSTILE_SECRET_KEY` on the API and restart it. Join once more to
   prove the bot check passes, then post a request without a token and expect
   "Bot check required".
7. Share the link.

Until the domain is verified in Resend, the API sends from Resend's test
sender (`EMAIL_FROM=onboarding@resend.dev`), which delivers only to the Resend
account owner's own address. Confirmation emails to other people fail, but
their signups are still stored and shown in Admin → People. Set
`WAITLIST_NOTIFY_EMAIL` to that owner address to get an alert per signup now.
Joining the second list marks the row `both` and counts on both filters.

## Why OpenNext and not vinext

Cloudflare suggests vinext for new Next.js projects. This app is an existing
Next 16 build with `next build --webpack`, `withSentryConfig`, `middleware.ts`
and Node `crypto` in route handlers. OpenNext keeps that exact `next build` and
adapts its output, so nothing in the app had to change. vinext replaces the
build with Vite and does not promise parity for those pieces.

## One-time setup (owner)

1. **Cloudflare account.** Sign in, note the account ID, and create an API
   token from the "Edit Cloudflare Workers" template.
2. **Turnstile.** Dashboard → Turnstile → Add widget. Hostnames: the
   `*.workers.dev` URL now, the real domain later. Keep the site key and the
   secret key.
3. **Web Analytics.** Dashboard → Analytics & Logs → Web Analytics → Add a
   site, choose the manual JS snippet, and copy only the `token` value.
4. **Worker secrets.** Run these in `apps/web`. Each one prompts for its value:

   ```bash
   pnpm exec wrangler login
   pnpm exec wrangler secret put JWT_SECRET        # same value as the API's
   pnpm exec wrangler secret put JWT_PUBLIC_KEY    # same value as the API's
   pnpm exec wrangler secret put API_INTERNAL_URL  # e.g. https://vnic1.tail76eb88.ts.net/api/v1
   ```

   Also set `BFF_TRUST_PROXY_HOPS=1`, plus `JWT_ISSUER`, `JWT_AUDIENCE` and
   `JWT_PUBLIC_KEYS` if the API uses them. `BFF_CLIENT_IP_SOURCE` is already in
   `wrangler.jsonc`.

5. **GitHub.** Create the environment `cloudflare-web` with:
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `JWT_SECRET`,
     `JWT_PUBLIC_KEY`.
   - Variables: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WEB_URL`,
     `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_CF_WEB_ANALYTICS_TOKEN`,
     and `NEXT_PUBLIC_SENTRY_DSN` (optional).
6. **API.** Set `TURNSTILE_SECRET_KEY` in `/home/ubuntu/promptpay/.env.production`
   and restart the API. From then on, every waitlist signup must pass the
   check. Leave it unset until the web build with the site key is live, or the
   live form gets refused.
7. **Google sign-in.** Add the Worker URL (and the domain later) to the OAuth
   client's authorized JavaScript origins.

## Deploy

Run Actions → **Deploy web to Cloudflare Workers** → Run workflow. To deploy
from a laptop instead, export the same build variables, then:

```bash
pnpm --filter "ateva-web^..." build
cd apps/web && pnpm cf:deploy
```

`cf:deploy` passes `--keep-vars`, so dashboard and `wrangler secret`
values survive each deploy.

## Local preview in the Workers runtime

```bash
pnpm --filter "ateva-web^..." build
cd apps/web && pnpm cf:preview   # serves on http://localhost:8787
```

Use `cf:preview`, not bare `wrangler dev`. The preview first loads the
pre-rendered pages into the cache; without that step every page returns 500
with `The argument 'path' ... Received ''`. Open it at `localhost`, not
`127.0.0.1`: `wrangler dev` presents requests as `localhost`, so the BFF's
same-origin check refuses form posts from `127.0.0.1` with a 403.

Put local runtime values in `apps/web/.dev.vars` (ignored by git), for example
`API_INTERNAL_URL=http://localhost:4002/api/v1`. Turnstile's test keys
(site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`)
always pass.

## When the domain is on Cloudflare

1. **Web.** In the Worker's Settings → Domains & Routes, add a Custom Domain
   for the apex (or `www`). Cloudflare creates the DNS record and certificate.
2. **API tunnel.** On the OCI host:

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create ateva-api
   cloudflared tunnel route dns ateva-api api.<domain>
   ```

   Then write `/etc/cloudflared/config.yml`:

   ```yaml
   tunnel: <tunnel-id>
   credentials-file: /etc/cloudflared/<tunnel-id>.json
   ingress:
     - hostname: api.<domain>
       service: http://127.0.0.1:4002
     - service: http_status:404
   ```

   Copy the credentials JSON from `~/.cloudflared/` to `/etc/cloudflared/`,
   then run `sudo cloudflared service install` and
   `sudo systemctl enable --now cloudflared`.

   Check it with `curl https://api.<domain>/api/v1/health`. After that,
   `tailscale funnel --bg 4002` can be turned off.

3. **Point everything at the domain.**
   - Update `API_INTERNAL_URL` (Worker secret) and `NEXT_PUBLIC_API_URL` /
     `NEXT_PUBLIC_WEB_URL` (GitHub variables).
   - On the API, set `WEB_BASE_URL` and `API_BASE_URL`.
   - Add the domain to the Turnstile widget hostnames.
   - Redeploy.
4. **Email.** Verify the domain in Resend (it gives DNS records to add in
   Cloudflare). Then set `EMAIL_DRIVER=resend`, `RESEND_API_KEY` and
   `EMAIL_FROM=hello@<domain>` on the API.
5. **Clients.** Ship a CLI and extension release whose production origin is
   `https://api.<domain>/api/v1` (`docs/ops/client-release.md`). Retire
   Vercel only after that.

## Limits to watch

- **Worker size.** The compressed limit is 3 MiB on the Free plan and 10 MiB on
  Paid. `pnpm cf:build` prints the size, and the bundle breakdown is in
  `.open-next/server-functions/default/handler.mjs.meta.json`.
- **Rate limiting.** With `BFF_CLIENT_IP_SOURCE=cf-connecting-ip`, the BFF keys
  its rate-limit identity on the IP Cloudflare reports. Do not set it on Vercel
  or Docker, where a client could send that header itself.
