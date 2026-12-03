-- 008_auctions.sql — Charsi-native auctions (feature 3).
-- Apply in the Neon SQL Editor after 001–007. Idempotent (IF NOT EXISTS).

-- New columns on listings. price_cents keeps its NOT NULL constraint and
-- mirrors starting_bid_cents at creation (see design Q2) so existing
-- price filters keep working; it is never an ask for auctions.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS listing_type TEXT NOT NULL DEFAULT 'fixed'
  CHECK (listing_type IN ('fixed', 'auction'));
ALTER TABLE listings ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS starting_bid_cents INTEGER
  CHECK (starting_bid_cents IS NULL OR starting_bid_cents >= 50);
ALTER TABLE listings ADD COLUMN IF NOT EXISTS current_bid_cents INTEGER
  CHECK (current_bid_cents IS NULL OR current_bid_cents >= 50);
ALTER TABLE listings ADD COLUMN IF NOT EXISTS current_bidder_id TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS current_bidder_name TEXT;

-- ends_at / starting_bid_cents are required exactly when listing_type='auction'.
-- (Enforce in the app layer too; a CHECK with a CASE keeps the DB honest.)
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_auction_fields_check;
ALTER TABLE listings ADD CONSTRAINT listings_auction_fields_check CHECK (
  (listing_type = 'fixed' AND ends_at IS NULL AND starting_bid_cents IS NULL)
  OR (listing_type = 'auction' AND ends_at IS NOT NULL AND starting_bid_cents IS NOT NULL)
);

-- 'ended' = auction closed with no bids (or winner released, see Q7).
-- Rebuild the status CHECK by name (same lesson as 005: drop by name).
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_status_check;
ALTER TABLE listings ADD CONSTRAINT listings_status_check CHECK (
  status IN ('active', 'reserved', 'sold', 'cancelled', 'draft', 'ended')
);

CREATE TABLE IF NOT EXISTS auction_bids (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  bidder_id TEXT NOT NULL,
  bidder_name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auction_bids_listing_idx
  ON auction_bids (listing_id, amount_cents DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS auction_bids_bidder_idx
  ON auction_bids (bidder_id, created_at DESC);
