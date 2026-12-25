-- 045_sample_orders.sql — flag sample (test) orders in the database.
-- Dan (Dec 25): order history shows Purchases, Sales and Demo orders,
-- and Demo orders reads like a third copy of Purchases. The hardcoded
-- demo rows stay as built-in examples, but real sample orders on a
-- user's account now need a flag in the database so the page can tell
-- them apart from real orders: is_sample on orders (and on listings,
-- so the sample listings behind them never leak into the marketplace,
-- My Listings or seller pages). The app reads the flag best-effort —
-- a pre-043 database simply shows no sample rows, never an error.
-- Apply in the Neon SQL Editor after 038. Idempotent (IF NOT EXISTS).
-- The seed rows themselves live in db/seeds/003_sample_orders_dan.sql —
-- apply that AFTER this migration.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_sample BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS orders_sample_idx ON orders (is_sample) WHERE is_sample;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS is_sample BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS listings_sample_idx ON listings (is_sample) WHERE is_sample;
