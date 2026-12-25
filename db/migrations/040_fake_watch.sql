-- Fake Watch (Dec 25, 2026) — Dan's public repertoire of fake eBay
-- listings, a mini-blog he feeds from chat and from the Discord
-- #fakes channel (dan's server 2). One row per flagged listing.
--
-- This is the LABELED DATA for the future fake detector (spec §19 /
-- slice 19, PR #41, flagged OFF): the why-fake signals are stored as
-- STRUCTURED values, not prose, so the detector seam can consume them
-- later. No auto-detection, no verdicts on cards Dan hasn't flagged —
-- this table only ever holds what Dan flagged.
--
-- Photos are never stored: image_urls holds links only (Discord CDN
-- URLs for #fakes screenshots, eBay image URLs otherwise).
--
-- ebay_item_id is nullable on purpose: an eBay shortcut link that
-- can't be resolved to an item id still gets a row (the flag is the
-- record), keyed by its Discord source message instead. The CHECK
-- enforces at least one identity. UNIQUE on ebay_item_id dedupes
-- re-posts of the same listing; the partial unique index dedupes
-- re-imports of the same Discord message.
--
-- Apply after db/migrations/033_slice18b_verified_dedupe.sql. Safe to
-- run twice. Until it is applied, the page renders its honest empty
-- state and the add route answers 503 (same pattern as the rest of
-- the Discord store code). Neon: paste this whole file in the SQL
-- Editor and run it.

CREATE TABLE IF NOT EXISTS fake_watch_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ebay_item_id TEXT,
  card_name TEXT NOT NULL,
  set_name TEXT,
  claimed_grade TEXT,
  seller_name TEXT,
  price_cents INTEGER,
  price_currency TEXT NOT NULL DEFAULT 'USD',
  spotted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'chat' CHECK (source IN ('chat', 'discord-fakes-channel')),
  source_message_id TEXT,
  source_guild_id TEXT,
  source_channel_id TEXT,
  source_url TEXT,
  signals TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  listing_status TEXT NOT NULL DEFAULT 'unknown' CHECK (listing_status IN ('unknown', 'active', 'ended', 'gone')),
  image_urls TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ebay_item_id IS NOT NULL OR source_message_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS fake_watch_entries_item_idx
  ON fake_watch_entries (ebay_item_id) WHERE ebay_item_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS fake_watch_entries_message_idx
  ON fake_watch_entries (source_message_id) WHERE source_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS fake_watch_entries_spotted_idx
  ON fake_watch_entries (spotted_at DESC, id DESC);
