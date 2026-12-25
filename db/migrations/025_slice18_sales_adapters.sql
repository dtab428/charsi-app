-- Slice 18 — sales-data adapters (Goldin + Fanatics Collect + Heritage)
-- + Charsi's own confirmed sales as a comp source (spec §18.3, §19.3, §20).
-- Apply after db/migrations/024_slice16_public_api.sql. Safe to run twice:
-- every statement is IF NOT EXISTS / ON CONFLICT.
--
-- price_sales gains the target sale-record fields (§19.3) it was missing:
-- buyer_premium_cents, hammer_price_cents, bid_count, cert_number,
-- sale_type, condition_raw. The table stays the one canonical store for
-- individual sales — no rename to Gemini's sales_comps, no new table.
-- Rows are keyed by item_id; house sales use a source-prefixed id
-- (goldin:<auction_id>:<lot>, fanatics:<item_id>, heritage:<url-hash>,
-- charsi:<order_id>) so a lot can never collide with an eBay item id.
-- cert_number is indexed: the cert trail tracks repeat sales and
-- resubmissions of one slab across platforms (§19.3).
--
-- Pre-025 databases keep working: the readers/writers in
-- src/lib/price-history.ts and src/lib/sales-ingest.ts fall back to the
-- 012 columns (item_id, print_key, grade_scope, card_id, price_cents,
-- sold_at, marketplace, source, url, title) when these columns are
-- absent, so the site renders until Dan pastes this migration.

ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS buyer_premium_cents INTEGER CHECK (buyer_premium_cents IS NULL OR buyer_premium_cents >= 0);
ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS hammer_price_cents INTEGER CHECK (hammer_price_cents IS NULL OR hammer_price_cents > 0);
ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS bid_count INTEGER CHECK (bid_count IS NULL OR bid_count >= 0);
ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS cert_number TEXT;
ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS sale_type TEXT;
ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS condition_raw TEXT;

CREATE INDEX IF NOT EXISTS price_sales_cert_idx ON price_sales (cert_number) WHERE cert_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS price_sales_source_sold_idx ON price_sales (source, sold_at DESC NULLS LAST);
