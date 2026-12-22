-- Charsi Discord bot, slice 4 (popcount half) — cached population reports.
-- Apply after db/migrations/012_price_history_sales.sql. In the Neon SQL Editor,
-- paste this whole file and run it. It is safe to run twice: every
-- statement is IF NOT EXISTS. No real user data is created here.
--
-- popcount_cache: one row per Charsi card + grader. PSA pops come from
-- CompsAPI (/v1/lookup + /v1/population) and BGS/CGC/SGC pops from
-- ReefAPI (search + card); the row stores the whole grade ladder as
-- JSONB so a repeat ask costs zero provider calls. Rows are refreshed
-- monthly (see POPCOUNT_CACHE_TTL_DAYS in src/lib/popcount-cache.ts) —
-- pops move slowly, and the free quotas (CompsAPI 100 requests/month,
-- ReefAPI 1,000 never-expiring credits) make a live fetch per ask
-- unaffordable at any volume.
--
-- CompsAPI's own terms put no time limit on keeping what was retrieved
-- ("we do not require you to delete it"), so this cache is allowed.
-- PSA's own Cert API is NOT a source here — its license forbids caching
-- pop data — and no PSA Data is ever stored from it.
--
-- The command works before this migration is applied: a missing table
-- is treated as a cache miss, never an error, so the site keeps working
-- until Dan pastes this in.

CREATE TABLE IF NOT EXISTS popcount_cache (
  card_id TEXT NOT NULL,
  grader TEXT NOT NULL CHECK (grader IN ('PSA', 'BGS', 'CGC', 'SGC')),
  spec_id TEXT,
  total_graded INT NOT NULL CHECK (total_graded >= 0),
  gem_rate NUMERIC,
  grades JSONB NOT NULL DEFAULT '{}'::jsonb,
  source TEXT NOT NULL CHECK (source IN ('compsapi', 'reefapi')),
  source_url TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, grader)
);
