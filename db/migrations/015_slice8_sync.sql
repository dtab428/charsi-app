-- Charsi Discord ecosystem, slice 8 — collection/wishlist sync +
-- sale updates, plus the §19.3 / §21 model additions.
-- Apply after db/migrations/014_discord_alerts_email_nullable.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS / DROP IF
-- EXISTS. No real user data is created here.
--
-- discord_imports.collection_entry_id: the author's collection entry
-- the draft was pre-filled from (slice 8 §15.2), when there is one.
-- Null when the author does not own the card — the draft still builds.
--
-- listings.origin (§21): how the listing was created — 'auto' for a
-- bot-ingested Discord post, 'manual' for a listing a user created
-- themselves (web, or a pasted import URL). Existing rows default to
-- 'manual': every listing before this migration was user-created.
-- source already exists (§21's 'web' is this repo's 'charsi', and its
-- 'external_import' is the per-provider 'ebay' / 'reddit' values —
-- no source values are renamed. listingSourceGroup() in
-- src/lib/marketplace.ts maps them into the §21 vocabulary.
--
-- listings.comps_snapshot (§19.3): the recent confirmed sales for the
-- print + grade, frozen onto the listing at ingest (median, low, high,
-- count, grade scope, date). Confirmed sales only — never pending or
-- unpaid. Internal Charsi sales feed comps only once payment confirms,
-- and that wiring belongs to slice 18 (§20), not this migration.
--
-- listings.external_status / external_checked_at (§19.3): the source
-- status of an externally imported listing ('live' / 'ended' /
-- 'unknown') and when it was last re-checked, for the
-- external-status cron. 'reserved' already exists in the status
-- CHECK (migration 008 added it, and 'ended' too) — nothing to add
-- there.

ALTER TABLE discord_imports
  ADD COLUMN IF NOT EXISTS collection_entry_id TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';

ALTER TABLE listings
  DROP CONSTRAINT IF EXISTS listings_origin_check;

ALTER TABLE listings
  ADD CONSTRAINT listings_origin_check CHECK (origin IN ('auto', 'manual'));

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS comps_snapshot JSONB;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS external_status TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS external_checked_at TIMESTAMPTZ;
