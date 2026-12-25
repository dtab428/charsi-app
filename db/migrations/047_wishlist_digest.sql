-- Proactive wishlist digest (Dan, Dec 25 ~03:34am): an occasional
-- status-update DM from the bot — "you've still got N cards in your
-- favorites, still looking for these?" — opt-in, weekly at most,
-- human voice. It NEVER replaces the watchbird alerts: new listings
-- and sales still ping instantly; the digest is only a check-in.
--
-- digest_enabled: off by default — nobody gets a digest until they
-- turn it on in account settings. digest_cadence: 'weekly' (default)
-- or 'monthly'. digest_last_sent_at: when the last digest DM went
-- out; the daily cron only sends when the cadence has elapsed since
-- then, so a re-run never double-sends.
--
-- The code reads/writes these columns with a 42703 fallback (see
-- src/lib/notifications.ts) — until this migration lands, the
-- settings read as digest off and the cron sends nothing, so the
-- code can deploy first without breaking the prefs form.
--
-- Numbering: 038 is the Discord backfill (merged PR #76), 039 staged
-- by subscription-cancel, 040 by fake-watch, 041 by card-aliases,
-- 042 is the notification image_url column. 043 saved_payment_methods,
-- 044 seller_discord_username, 045 sample_orders, 046 social_connections_claims
-- were staged by other builds while this branch was open — this file is 047.
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS digest_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS digest_cadence TEXT NOT NULL DEFAULT 'weekly';
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS digest_last_sent_at TIMESTAMPTZ NULL;
