# Developer Waitlist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a developer join an email-only waitlist from the homepage, stored beside business signups.

**Architecture:** Reuse `advertiser_waitlist`; an optional `audience` on the public
POST picks `source`. `WaitlistSignup` gains an `audience` prop; the homepage close
section renders the developer variant at `#waitlist`.

**Tech Stack:** NestJS + class-validator, Prisma, Next.js, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-03-developer-waitlist-design.md`

## Global Constraints

- No Prisma migration.
- `source` values: `advertisers_page` (default, unchanged) and `developers_page`.
- Audit rows never carry the email.

## Review Focus

- Unknown `audience` value (e.g. `"admin"`): 400 from validation, no row.
- Omitted `audience`: behaves exactly as today (`advertisers_page`).
- Email already on the list as a business, then submitted as a developer: 200 `alreadySignedUp`, row untouched.
- Signed-in visitor on the homepage: still sees "Open dashboard", not the form.
- Failed developer submit: no success state, draft email kept.

---

### Task 1: API accepts `audience`

**Files:** Modify `apps/api/src/marketing/dto/waitlist.dto.ts`, `apps/api/src/marketing/waitlist.service.ts`; Test `apps/api/src/marketing/waitlist.service.spec.ts`, `apps/api/src/marketing/dto` validation via a new case in the service spec using `class-validator` `validate`.

**Interfaces — Produces:** `CreateWaitlistDto.audience?: 'advertiser' | 'developer'`; POST body field `audience`.

- [ ] Tests: `stores developers_page source for audience developer` (create data `source: 'developers_page'`, audit `afterSnap.source` same); `defaults to advertisers_page when audience is omitted`; `rejects an unknown audience` (`validate(plainToInstance(CreateWaitlistDto,{email:'a@b.co',consent:true,audience:'admin'}))` has an `audience` error).
- [ ] Run `pnpm --filter ateva-api exec vitest run src/marketing/waitlist.service.spec.ts` — FAIL.
- [ ] Add `@IsOptional() @IsIn(['advertiser','developer'])` field; service maps to source; consent message becomes "Consent is required before we can add you to the waitlist".
- [ ] Re-run — PASS. Commit.

### Task 2: Developer form on the homepage

**Files:** Modify `apps/web/src/components/waitlist-signup.tsx`, `apps/web/src/components/home/home-action.tsx`, `home-header.tsx`, `close-section.tsx`; Test new `apps/web/src/components/waitlist-signup.test.tsx`, update `home/home-action.test.tsx`.

**Interfaces — Consumes:** POST `/api/marketing/waitlist` with `audience: 'developer'`. **Produces:** `WaitlistSignup({ audience?: 'advertiser' | 'developer' })`.

- [ ] Tests: developer variant has no Company/Country fields, posts `{email, consent:true, audience:'developer'}`, shows "You're on the developer waitlist" on 200; on a 500 shows no success and keeps the email; advertiser variant (no prop) does not send `audience`. HomeAction signed-out link: name "Join the waitlist", href `/#waitlist`.
- [ ] Run `pnpm --filter ateva-web exec vitest run src/components/waitlist-signup.test.tsx src/components/home` — FAIL.
- [ ] Implement; close section shows the developer form (signed out) with id `waitlist` plus a "create an account" link to `/auth/signup?role=developer`; header primary goes to `/#waitlist` with label "Join waitlist".
- [ ] Re-run — PASS. Typecheck + lint web and api. Check the homepage in a browser (light and Midnight palettes). Commit.
