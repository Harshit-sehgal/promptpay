-- Additive attribution columns and audience index for waitlist tracking.
ALTER TABLE "advertiser_waitlist"
  ADD COLUMN IF NOT EXISTS "utm_source" TEXT,
  ADD COLUMN IF NOT EXISTS "utm_medium" TEXT,
  ADD COLUMN IF NOT EXISTS "utm_campaign" TEXT,
  ADD COLUMN IF NOT EXISTS "referrer" TEXT;

CREATE INDEX IF NOT EXISTS "advertiser_waitlist_source_created_at_idx"
  ON "advertiser_waitlist"("source", "created_at");
