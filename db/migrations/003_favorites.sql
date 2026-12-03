-- Charsi marketplace, slice 2 — favorites notifications.
-- Apply after db/migrations/001_marketplace.sql (listing_alerts references
-- listings). In the Neon SQL Editor, paste this whole file and run it. It
-- is safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- favorite_last_seen records the last time a user viewed their wishlist,
-- per favorited card/print. print_slug is '' when the favorite has no
-- specific printing. A listing created after last_seen_at counts as "new"
-- for that favorite; no row means everything currently listed counts.
-- user_alerts is the opt-in alert email (Discord sign-in carries no email,
-- so the user types one on the account page). listing_alerts records which
-- listings a user has already been emailed about, so the cron job sends
-- each new listing at most once per user.

CREATE TABLE IF NOT EXISTS favorite_last_seen (
  user_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  print_slug TEXT NOT NULL DEFAULT '',
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, card_id, print_slug)
);

CREATE INDEX IF NOT EXISTS favorite_last_seen_user_idx ON favorite_last_seen (user_id);

CREATE TABLE IF NOT EXISTS user_alerts (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS listing_alerts (
  user_id TEXT NOT NULL,
  listing_id UUID NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);

CREATE INDEX IF NOT EXISTS listing_alerts_listing_idx ON listing_alerts (listing_id);
