-- Slice 18B (§34.2–§34.3) — verified (officiated) status + marketplace-native
-- dedupe key on price_sales.
-- Apply after db/migrations/032_slice24_server_digests.sql. Safe to run
-- twice: every statement is IF NOT EXISTS / guarded.
--
-- Number 033: 031 is claimed by the discord-pull-history-fix build and
-- 032 is slice 24 (merged PR #64) — verified across main and all open
-- branches Dec 25, so 033 is the next free number.
--
-- verified: explicit officiated status (§34.3, Dan Dec 22 ~11:29pm). A sale
-- earns it by passing the cert check with a confirmed all-in price and a
-- recorded source. Once officiated, that sale is served from our DB forever
-- and is NEVER re-fetched. New rows land unverified (FALSE) until a check
-- passes them; a row with no cert stays unverified, never auto-verified.
-- source_item_id: the marketplace-native id (e.g. the eBay item id), so the
-- same sale arriving from two different APIs/collectors still lands as ONE
-- row. Unique on (source, source_item_id) — `source` is the marketplace.
-- Backfill: item_id IS the native id for eBay rows (012) and the
-- source-prefixed id for house rows (025), and it is the primary key, so
-- copying it into source_item_id keeps every existing pair unique and
-- keeps every existing reader working (pre-033 readers fall back to the
-- 012/025 columns, as before).
--
-- Neon: paste this whole file in the SQL Editor and run it. Until it is
-- applied, the writers fall back to the 025 columns (verified and
-- source_item_id are dropped, the all-in price still lands) and the
-- readers treat every row as unverified.

ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS source_item_id TEXT;

UPDATE price_sales SET source_item_id = item_id WHERE source_item_id IS NULL;

-- Partial index: rows written before 033 always have source_item_id
-- backfilled, but a NULL must never collide with another NULL.
CREATE UNIQUE INDEX IF NOT EXISTS price_sales_source_item_uidx
  ON price_sales (source, source_item_id)
  WHERE source_item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS price_sales_verified_idx ON price_sales (verified) WHERE verified;
