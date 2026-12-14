-- Waitlist share links: each signup gets a referral code, and a signup that
-- arrives through one records who referred it. Additive and nullable, so an
-- API still on the previous release keeps working against this schema.
ALTER TABLE "advertiser_waitlist"
  ADD COLUMN IF NOT EXISTS "referral_code" TEXT,
  ADD COLUMN IF NOT EXISTS "referred_by_id" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "advertiser_waitlist_referral_code_key"
  ON "advertiser_waitlist"("referral_code");

CREATE INDEX IF NOT EXISTS "advertiser_waitlist_referred_by_id_idx"
  ON "advertiser_waitlist"("referred_by_id");

ALTER TABLE "advertiser_waitlist"
  ADD CONSTRAINT "advertiser_waitlist_referred_by_id_fkey"
  FOREIGN KEY ("referred_by_id") REFERENCES "advertiser_waitlist"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
