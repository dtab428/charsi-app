-- 054: eBay listing watches (Dec 25, 2026 — listing-watch slice).
--
-- One row per user + eBay listing. A listing watch is tied to ONE
-- auction and auto-closes when it ends; the row stays as history (DB
-- space is cheap). This is the listing-level favorite, distinct from
-- the card watch (a wishlist entry, open-ended, across any platform):
-- a listing watch ends with the auction, a card favorite never ends.
--
-- Number 054: verified free on current main (ba1a35e, Dec 26) — the
-- tree's highest migration is 053_series_refresh_state.sql; 051 is
-- the on-demand queue (PR #158, open) and 052 is unclaimed, so 054
-- does not collide. Apply any time. In the Neon SQL Editor, paste
-- this whole file and run it. It is safe to run twice: every
-- statement is IF NOT EXISTS. No real user data is created here.
--
-- Code reads and writes this table best-effort (the same degrade
-- pattern as the migration 039 cancel columns and the 050
-- bot-removed column), so the site keeps working until this is
-- applied — a pre-054 database simply has no listing watches, and
-- the watch commands answer that the table is not applied yet.
CREATE TABLE IF NOT EXISTS ebay_listing_watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  ebay_item_id text NOT NULL,
  listing_url text NOT NULL,
  title text NOT NULL,
  image_url text,
  listed_at timestamptz,
  ends_at timestamptz,
  current_price_cents integer,
  currency text NOT NULL DEFAULT 'USD',
  bid_count integer,
  card_id text,
  card_name text,
  print_slug text,
  grade_company text,
  grade text,
  max_bid_cents integer,
  status text NOT NULL DEFAULT 'active',
  last_checked_at timestamptz,
  last_error text,
  consecutive_failures integer NOT NULL DEFAULT 0,
  notified_1h boolean NOT NULL DEFAULT false,
  notified_15m boolean NOT NULL DEFAULT false,
  notified_5m boolean NOT NULL DEFAULT false,
  notified_passed_max boolean NOT NULL DEFAULT false,
  notified_ended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

-- One active watch per user + listing: re-watching the same listing
-- updates the max instead of doubling the row.
CREATE UNIQUE INDEX IF NOT EXISTS ebay_listing_watches_active_unique
  ON ebay_listing_watches (user_id, ebay_item_id) WHERE status = 'active';

-- The poller reads active watches ending soonest.
CREATE INDEX IF NOT EXISTS ebay_listing_watches_poll_idx
  ON ebay_listing_watches (status, ends_at);

-- The Watching home reads one user's watches, newest first.
CREATE INDEX IF NOT EXISTS ebay_listing_watches_user_idx
  ON ebay_listing_watches (user_id, created_at DESC);
