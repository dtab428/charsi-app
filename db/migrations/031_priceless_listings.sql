-- Priceless (Best Offer) listings — the Dec 22 decision, now enforced
-- in the Discord pull: a card match with no scrapable price becomes a
-- Best Offer draft with NO price, never skipped. The rule keys on the
-- ABSENCE of a price, not on wording — OBO, no wording, any wording:
-- any matched post with no price drafts priceless.
--
-- price_cents NULL means "awaiting price": the listing shows as Best
-- Offer (offers enabled, flagged "Awaiting price — ask the seller"),
-- and it cannot check out until the seller sets a price (see the guard
-- in src/lib/checkout.ts). Auctions are unaffected — price_cents
-- mirrors the starting bid there, so it is never NULL for an auction.
--
-- Apply after db/migrations/030_slice15_referral_signup.sql. In the
-- Neon SQL Editor, paste this whole file and run it. It is safe to
-- run twice. Until it is applied, the pull keeps the old behavior for
-- priceless posts only in one safe way: createListing throws on the
-- NOT NULL column, the route counts a failure, and the message is
-- retried on the next run instead of being lost — the history-fetch
-- fix in the same change works with or without this migration.

ALTER TABLE listings ALTER COLUMN price_cents DROP NOT NULL;
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_price_cents_check;
ALTER TABLE listings ADD CONSTRAINT listings_price_cents_check CHECK (price_cents IS NULL OR price_cents >= 50);
