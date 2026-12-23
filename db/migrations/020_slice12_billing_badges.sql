-- Charsi platform, slice 12 — server subscription + Seller badge
-- (spec §16.3, §17.3, §19.3, §26 A). Apply after
-- db/migrations/016_slice9_timestamp_photo.sql (and after 017/018/019
-- when those land — every statement here is IF NOT EXISTS / ON
-- CONFLICT, so order against them does not matter). In the Neon SQL
-- Editor, paste this whole file and run it. Safe to run twice.
--
-- Revenue model (DECIDED Dec 22, do not re-litigate): free 30-day
-- pilot, then $19/month server subscription + 1% per sale through
-- Charsi. Members never pay for roles or the Seller badge; the server
-- admin pays for usage + the per-sale take. Fee framing: Stripe
-- processing ~3% + Charsi 1% = ~4% total vs eBay ~13%+.
--
-- Billing seam: slice 11's migration 019 already adds billing_status
-- + pilot_started_at to discord_servers; the two ALTERs below repeat
-- them with the same definitions so this file is self-contained on a
-- base that has not merged slice 11 yet, and a no-op once it has.
-- This slice adds only the subscription bookkeeping columns
-- (stripe_subscription_id + billing_updated_at) on top.
--
-- Stripe TEST MODE ONLY. No live payments anywhere in this slice.
-- The dispute / chargeback design (§17.4: direct vs destination
-- charges, who bears chargeback risk, payout holds) is NOT decided —
-- the webhook only records subscription state from Stripe events in
-- test mode. No live payments in the pilot until that design is
-- decided.
--
-- Seller badge: a per-user badge (NOT a per-server role, NOT sold).
-- Granted after a short verification step — Discord account age >= 30
-- days + a one-click attestation — recorded in seller_badges.
-- Members are never charged for it.

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'pilot'
    CHECK (billing_status IN ('pilot', 'active', 'past_due', 'cancelled'));

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS pilot_started_at TIMESTAMPTZ;

-- Stripe subscription bookkeeping (test mode only). The subscription
-- itself is created in the Stripe dashboard (test mode) or a later
-- slice's Checkout/portal flow with metadata guild_id set; the
-- webhook (src/lib/stripe-webhook.ts) records the state here.
ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT;

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS billing_updated_at TIMESTAMPTZ;

-- Seller badge (one row per verified seller; the user id IS the
-- Discord user id — single identity, §18.1). revoked_at is null
-- while the badge is live; a re-grant clears it.
CREATE TABLE IF NOT EXISTS seller_badges (
  user_id TEXT PRIMARY KEY,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  method TEXT NOT NULL,
  attested_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

-- Grandfather the test server's row if it does not exist yet (slice
-- 11's migration 019 seeds it as billing 'active'; this insert only
-- fires when the row is absent, so it can never downgrade that seed).
-- A fresh test-server row starts its 30-day pilot now.
INSERT INTO discord_servers (guild_id, name, enabled, billing_status, pilot_started_at)
VALUES ('1169678288780804176', 'dan''s server 2', TRUE, 'pilot', now())
ON CONFLICT (guild_id) DO NOTHING;
