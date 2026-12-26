-- Charsi listing favorites (Dec 26, 2026 — wishlist category 3):
-- favoriting one specific listing on Charsi itself. The wishlist
-- model before this was card-level only (a card + print + grade
-- that alerts when a NEW listing of that card appears); a listing
-- favorite is the opposite direction — one exact listing the user
-- already found, watched for its own price changes, sale, and
-- removal. The wild-listing watches (eBay etc.) live in their own
-- table (migration 054, eBay listing-watch slice); this table is
-- Charsi listings only.
--
-- Number 055: verified free on current main (2a1cd98, Dec 26) —
-- main's highest migration is 053_series_refresh_state.sql; 051 is
-- the on-demand queue (PR #158 branch), 052 was reverted by PR
-- #153, and 054 is double-claimed by the eBay listing-watch
-- branch AND the Discord-import provenance slice — both need to
-- reconcile to one 054 before either merges, so 055 does not
-- collide with either. Apply any time after merge. In the Neon
-- SQL Editor, paste this whole file and run it. It is safe to run
-- twice: every statement is IF NOT EXISTS. No real user data is
-- created here.
--
-- Code reads and writes this table best-effort (the same degrade
-- pattern as the favorite_last_seen table): a pre-055 database
-- reads every listing as not favorited, and the toggle answers
-- 503 until this is applied — the site keeps working, the heart
-- just cannot save yet.
--
-- listing_id references listings with ON DELETE CASCADE so a
-- hard-deleted listing never strands a favorite row. Listings are
-- normally soft-deleted (status 'cancelled'), so the row usually
-- survives to show the "removed" state in the Watching view until
-- the user unfavorites it.

CREATE TABLE IF NOT EXISTS listing_favorites (
  user_id TEXT NOT NULL,
  listing_id UUID NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);

CREATE INDEX IF NOT EXISTS listing_favorites_user_idx ON listing_favorites (user_id);
CREATE INDEX IF NOT EXISTS listing_favorites_listing_idx ON listing_favorites (listing_id);
