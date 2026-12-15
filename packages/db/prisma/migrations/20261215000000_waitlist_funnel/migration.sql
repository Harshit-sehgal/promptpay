-- Anonymous daily counters for the waitlist form (seen, started). No person,
-- device or IP is stored, only a number per day, step and list.
CREATE TABLE IF NOT EXISTS "waitlist_funnel_daily" (
  "day" DATE NOT NULL,
  "step" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "waitlist_funnel_daily_pkey" PRIMARY KEY ("day", "step", "audience")
);
