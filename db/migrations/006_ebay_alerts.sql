-- Charsi marketplace, slice 2 — eBay new-listing alerts (feature 1).
-- Apply after db/migrations/003_favorites.sql (the eBay pass runs inside
-- the favorites-alerts cron). In the Neon SQL Editor, paste this whole
-- file and run it. It is safe to run twice: every statement is
-- IF NOT EXISTS. No real user data is created here.
--
-- ebay_listing_alerts records which eBay items a user has already been
-- emailed about, so the cron job sends each new eBay listing at most
-- once per user. listing_alerts cannot hold eBay item IDs: its
-- listing_id is a UUID foreign key to listings. ebay_favorite_checks
-- records the last time each favorited card/print was searched on
-- eBay, so the cron job rotates through favorites stalest-first (at
-- most 10 per run, max 2 per user) instead of searching every favorite
-- every run.
--
-- Until this migration is applied the cron route's eBay pass skips
-- itself for the run (the tables do not exist yet) and the Charsi
-- alerts keep working; apply it to turn the eBay pass on.

CREATE TABLE IF NOT EXISTS ebay_listing_alerts (
  user_id TEXT NOT NULL,
  ebay_item_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  print_slug TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, ebay_item_id)
);

CREATE INDEX IF NOT EXISTS ebay_listing_alerts_user_idx ON ebay_listing_alerts (user_id);

CREATE TABLE IF NOT EXISTS ebay_favorite_checks (
  user_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  print_slug TEXT NOT NULL DEFAULT '',
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, card_id, print_slug)
);

CREATE INDEX IF NOT EXISTS ebay_favorite_checks_user_idx ON ebay_favorite_checks (user_id);
