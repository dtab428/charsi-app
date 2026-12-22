-- Charsi price history, stage 1 — individual sales + grade-scoped series.
-- Apply after db/migrations/011_discord_scrape.sql. In the Neon SQL Editor,
-- paste this whole file and run it. It is safe to run twice: every statement
-- is IF NOT EXISTS / ON CONFLICT.
--
-- price_sales: one row per sold eBay item, deduped by item_id. The daily
-- refresh cron and /lastsold store the sales they already fetch instead of
-- throwing the rows away; the card-page chart draws them as dots. Only
-- clean sales are stored (no flagged lots/replicas/outliers, price
-- required); an item with no item_id is skipped because it cannot be
-- deduped. Rows accumulate forward-only — nothing backfills sales older
-- than the first fetch for a print, and non-favorited prints get no rows.
--
-- grade_scope: price_history gains a grade_scope column so Raw / PSA 8 /
-- PSA 9 are separate series instead of one row per print per day. The key
-- stays `<cardId>::<slug>` (that key is parsed elsewhere); the scope is a
-- second key part: 'raw', or '<COMPANY>-<grade>' e.g. 'PSA-8', 'BGS-9.5'.
-- Existing rows become the 'raw' series via the DEFAULT, so history
-- collected before this migration keeps rendering unchanged.
--
-- Credit note: the refresh still fetches limit=10 per series (20 + 10 =
-- 30 SoldComps credits), so the 2-series-per-run budget (~60 credits/day,
-- ~1,800/month) is unchanged. Storing the returned items costs no extra
-- credits. Each favorited (print, grade) pair gets its first row — and up
-- to its 10 most recent sales — on its next due cron run, stalest first;
-- that rotation IS the backfill, and it is credit-bounded by design.

CREATE TABLE IF NOT EXISTS price_sales (
  item_id TEXT PRIMARY KEY,
  print_key TEXT NOT NULL,
  grade_scope TEXT NOT NULL DEFAULT 'raw',
  card_id TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  sold_at TIMESTAMPTZ,
  marketplace TEXT NOT NULL DEFAULT 'ebay',
  source TEXT NOT NULL DEFAULT 'soldcomps',
  url TEXT,
  title TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS price_sales_print_scope_sold_idx ON price_sales (print_key, grade_scope, sold_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS price_sales_card_scope_sold_idx ON price_sales (card_id, grade_scope, sold_at DESC NULLS LAST);

ALTER TABLE price_history ADD COLUMN IF NOT EXISTS grade_scope TEXT NOT NULL DEFAULT 'raw';

-- Widen the primary key from (print_key, day) to (print_key, grade_scope,
-- day). The constraint name is deterministic (price_history_pkey), so the
-- DROP + ADD pair is safe to run twice.
ALTER TABLE price_history DROP CONSTRAINT IF EXISTS price_history_pkey;
ALTER TABLE price_history ADD CONSTRAINT price_history_pkey PRIMARY KEY (print_key, grade_scope, day);

CREATE INDEX IF NOT EXISTS price_history_print_scope_day_idx ON price_history (print_key, grade_scope, day DESC);
