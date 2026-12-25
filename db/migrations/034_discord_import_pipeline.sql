-- 034_discord_import_pipeline.sql — Discord import pipeline (Dec 24, 2026):
-- every post shape drafts. Dan: the system must be ready for any case
-- scenario — a post may have no price, many cards with many prices, many
-- cards for one price (a lot), a bare card name, or one photo holding
-- several cards.
--
-- Priceless drafts (price_cents NULL) already landed in migration 031
-- (priceless_listings.sql); this migration only adds what the pipeline
-- needs on top of it. Apply after 033_slice18b_verified_dedupe.sql.
--
-- 1. Lots: lot_items JSONB — the cards in a lot listing (one listing,
--    one price, many cards). card_id stays the first card, for the
--    photo/search; the full contents live here and in the notes.
-- 2. Multi-draft messages: discord_imports gains a surrogate key so one
--    message can link to several draft listings (one per card, or one
--    lot). The old PRIMARY KEY on message_id is dropped; dedupe is now
--    UNIQUE (message_id, listing_id). Skipped rows carry a NULL
--    listing_id, and Postgres treats NULLs as distinct in a unique
--    index, so a message can still only be skipped once in practice —
--    the pull checks the seen set before it ever records.
--
-- Safe to run twice: every clause is IF NOT EXISTS / IF EXISTS.

ALTER TABLE listings ADD COLUMN IF NOT EXISTS lot_items JSONB;

ALTER TABLE discord_imports DROP CONSTRAINT IF EXISTS discord_imports_pkey;
ALTER TABLE discord_imports ADD COLUMN IF NOT EXISTS id BIGSERIAL PRIMARY KEY;
CREATE UNIQUE INDEX IF NOT EXISTS discord_imports_message_listing_idx
  ON discord_imports (message_id, listing_id);
