-- Slice 13: live drops (spec §16.3).
--
-- A drop is a listing with a schedule: drop_starts_at marks it a drop
-- (NULL = not a drop). The listing itself stays the single source of
-- truth for price, stock (quantity) and status — a drop is never a
-- second listing type, and nothing here renames an existing table or
-- column. All statements are IF NOT EXISTS so the migration is safe
-- to re-run, and so it applies cleanly on main (016) or after the
-- unmerged 017–020 migrations — none of them touch these columns.
--
-- Stock model: quantity is the drop's total stock. A claim holds one
-- unit for an hour; payment decrements quantity by one (see
-- src/lib/drops.ts payDropClaim). The listing flips to 'sold' when
-- quantity hits zero — sold-out is automatic, never a manual step.
-- drop_claims is the claim ledger; the partial unique index is the
-- backstop for "one active claim per buyer per drop" (the claim
-- function also checks it inside its transaction).

ALTER TABLE listings ADD COLUMN IF NOT EXISTS drop_starts_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS drop_channel_id TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS drop_live_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS drop_announced_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS drop_sold_out_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS drop_sold_out_announced_at TIMESTAMPTZ;

-- The drop claim an order is paying for (one unit). Read best-effort
-- by the webhook — a pre-021 database answers "no claim" and the
-- order follows the ordinary fixed-price path.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS drop_claim_id TEXT;

CREATE TABLE IF NOT EXISTS drop_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id TEXT NOT NULL REFERENCES listings(id),
  buyer_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'paid', 'released', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS drop_claims_listing_idx
  ON drop_claims (listing_id, status, expires_at);

-- One ACTIVE claim per buyer per drop. Expired claims are flipped to
-- 'expired' by the claim function / drops cron before a new claim is
-- taken, so a lapsed claim never blocks a fresh one.
CREATE UNIQUE INDEX IF NOT EXISTS drop_claims_one_active_per_buyer
  ON drop_claims (listing_id, buyer_id) WHERE status = 'claimed';
