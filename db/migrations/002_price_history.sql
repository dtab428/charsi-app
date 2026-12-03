-- Charsi marketplace, slice 2 (recent solds + price history).
-- Apply once, after DATABASE_URL is provisioned (Vercel → Storage → Neon,
-- connected to the charsi-app project). In the Neon SQL Editor, paste this
-- whole file and run it. It is safe to run twice: every statement is
-- IF NOT EXISTS.
--
-- One row per print per day: the median eBay sold price for that print,
-- refreshed by the daily cron (GET /api/cron/refresh-prices) for favorited
-- prints only. The card page reads this table; it never calls the SoldComps
-- API live. Prices come from SoldComps.io — see src/lib/soldcomps.ts.

CREATE TABLE IF NOT EXISTS price_history (
  print_key TEXT NOT NULL,
  day DATE NOT NULL,
  median_cents INTEGER NOT NULL,
  p25_cents INTEGER,
  p75_cents INTEGER,
  sale_count INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'soldcomps',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (print_key, day)
);

CREATE INDEX IF NOT EXISTS price_history_print_day_idx ON price_history (print_key, day DESC);
