-- Charsi marketplace, slice 2 — eBay import ownership verification (feature 2).
-- Apply in the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user data
-- is created here. This migration does not depend on 006_ebay_alerts.sql
-- (feature 1's eBay alerts tables) — either can be applied first.
--
-- import_verifications holds the one description-token code per imported
-- eBay listing. The seller adds the code to their eBay listing
-- description; a match marks the Charsi listing verified-owner (a trust
-- badge, not a publish gate). Codes expire after 7 days — an expired
-- code needs a fresh one, issued by the verify route. One row per
-- listing (listing_id is the primary key); re-issuing a code replaces
-- the pending one. Rows disappear with their listing (ON DELETE CASCADE).
--
-- Until this migration is applied the verify route answers 503 with
-- setup instructions, and the listing page treats every eBay import as
-- unverified; apply it to turn verification on.

CREATE TABLE IF NOT EXISTS import_verifications (
  listing_id UUID PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS import_verifications_user_idx ON import_verifications (user_id);
