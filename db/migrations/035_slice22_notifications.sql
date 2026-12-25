-- Charsi notification center, slice 22 (spec §25, Dan Dec 22 + Dec 24).
-- Apply after db/migrations/034_discord_import_pipeline.sql.
-- (Renumbered three times: the Discord-pull fix claimed 031 on main,
-- slice 18B claimed 033, the import pipeline claimed 034 — this is
-- 035.)
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- The feed is the source of truth: one row per event per user
-- (offer received, outbid, sale, order shipped, ticket reply,
-- wishlist / saved-search match). Delivery channels fan out from the
-- row — Discord DM (ON by default), email (opt-in), browser push
-- (opt-in, slice 22 part 2), SMS (opt-in, LATER — no sender yet, the
-- toggle is present in settings but disabled, never faked). One event
-- is one notification record, never one per channel.
--
-- Saved searches (eBay-style, Dan Dec 24): a user saves a search
-- (card and/or free-text query, optional max price) and gets notified
-- on new matching listings — instantly for Charsi listings, via the
-- favorites-alerts cron for eBay — and, when asked, when a matching
-- card sells. Per-search toggles (notify_new / notify_sold) are the
-- per-item control; there are deliberately no per-favorite toggles —
-- removing a card from the wishlist stops its alerts.
--
-- notifications: one row per event. The unique key (user, type, ref)
-- dedupes redelivered webhooks and double emits: the same offer
-- accepted twice is still one notification. ref_type/ref_id name the
-- thing the event is about ('offer', 'listing', 'order', 'ticket').
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  ref_type TEXT,
  ref_id TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx
  ON notifications (user_id, created_at DESC) WHERE is_read = FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_key
  ON notifications (user_id, type, ref_type, ref_id)
  WHERE ref_type IS NOT NULL AND ref_id IS NOT NULL;

-- notification_preferences: per-user channel toggles for the feed.
-- Discord DM is ON by default (Dan, Dec 22); email, push and SMS are
-- opt-in. muted_types lets a user silence one event kind (e.g. no
-- outbid pings) without turning everything off. No row means defaults:
-- DM on, everything else off, nothing muted.
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id TEXT PRIMARY KEY,
  discord_dm BOOLEAN NOT NULL DEFAULT TRUE,
  email BOOLEAN NOT NULL DEFAULT FALSE,
  push BOOLEAN NOT NULL DEFAULT FALSE,
  sms BOOLEAN NOT NULL DEFAULT FALSE,
  muted_types TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- saved_searches: a user's saved searches for alerts. card_id scopes
-- the search to one card (null = free-text only); query is the
-- free-text match against card name / print label; max_price_cents is
-- an optional cap (null = any price). notify_new fires on new
-- listings, notify_sold when a matching card sells.
--
-- Watchbird (Dan, Dec 24 ~11:48pm): a watch is per-card with optional
-- grade and/or condition filters. grade_company + grade scope it to
-- one grade (e.g. PSA + 9); condition scopes it to one raw condition
-- (e.g. Near Mint) — graded listings have no condition, so a
-- condition filter never matches a graded listing. target_type is the
-- watch target kind: 'card' today; 'pack' and 'box' later (sealed
-- product) — the matcher only implements 'card' for now and never
-- pretends a pack/box watch matched. The watch is the target, not the
-- table: adding a kind later is a matcher branch, not a new store.
CREATE TABLE IF NOT EXISTS saved_searches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT 'card',
  card_id TEXT,
  query TEXT NOT NULL DEFAULT '',
  max_price_cents INTEGER,
  -- Optional print filter (e.g. 'reverse-holo'): '' watches every
  -- print, a slug matches only that print — Dan's scanner watches
  -- Rayquaza Deoxys #22 and Espeon #4/113 reverse holo only, so the
  -- seed needs this to be faithful (Dec 25).
  print_slug TEXT NOT NULL DEFAULT '',
  grade_company TEXT,
  grade TEXT,
  condition TEXT,
  notify_new BOOLEAN NOT NULL DEFAULT TRUE,
  notify_sold BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS saved_searches_user_created_idx
  ON saved_searches (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS saved_searches_card_idx
  ON saved_searches (card_id) WHERE card_id IS NOT NULL;

-- notification_last_seen: the bell's read state (Dan, Dec 25
-- ~00:15am). The bell's number is "new since your last visit":
-- unread = notifications created after last_seen_at (and not
-- individually marked read). Opening the bell stamps last_seen_at =
-- now, which resets the count to zero. No row yet means the user has
-- never opened the bell, so everything unread counts.
CREATE TABLE IF NOT EXISTS notification_last_seen (
  user_id TEXT PRIMARY KEY,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
