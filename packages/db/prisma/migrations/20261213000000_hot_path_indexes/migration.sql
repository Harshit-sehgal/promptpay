-- Drop 100% redundant non-unique indexes already backed by identical UNIQUE indexes.
DROP INDEX IF EXISTS "wait_attestations_user_id_device_id_wait_state_id_idx";
DROP INDEX IF EXISTS "referrals_referredId_idx";

-- Additive hot-path indexes for fraud, webhook/outbox crons, ledger/payout lists, and exports.
CREATE INDEX IF NOT EXISTS "devices_fingerprintHash_idx" ON "devices"("fingerprintHash");
CREATE INDEX IF NOT EXISTS "wait_state_events_userId_sessionId_idx" ON "wait_state_events"("userId", "sessionId");
CREATE INDEX IF NOT EXISTS "agent_sessions_status_updated_at_idx" ON "agent_sessions"("status", "updated_at");
CREATE INDEX IF NOT EXISTS "ad_impressions_userId_createdAt_idx" ON "ad_impressions"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "ad_impressions_waitStateId_idx" ON "ad_impressions"("waitStateId");
CREATE INDEX IF NOT EXISTS "earnings_ledger_userId_createdAt_idx" ON "earnings_ledger"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "advertiser_ledger_stripePaymentIntentId_idx" ON "advertiser_ledger"("stripePaymentIntentId");
CREATE INDEX IF NOT EXISTS "platform_ledger_referenceId_idx" ON "platform_ledger"("referenceId");
CREATE INDEX IF NOT EXISTS "payout_requests_userId_createdAt_idx" ON "payout_requests"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "payout_requests_status_createdAt_idx" ON "payout_requests"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "payout_transactions_status_createdAt_idx" ON "payout_transactions"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "webhook_events_processingStatus_updatedAt_idx" ON "webhook_events"("processingStatus", "updatedAt");
CREATE INDEX IF NOT EXISTS "audit_outbox_drain_idx" ON "audit_outbox"("processed_at", "failed_at", "next_retry_at");
CREATE INDEX IF NOT EXISTS "audit_outbox_dead_letter_idx" ON "audit_outbox"("resolved_at", "failed_at");
CREATE INDEX IF NOT EXISTS "consents_userId_createdAt_idx" ON "consents"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "person_tags_subjectType_tag_idx" ON "person_tags"("subjectType", "tag");
