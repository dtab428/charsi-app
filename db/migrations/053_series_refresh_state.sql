-- Per-series batch watermark (slice 3c — batch workers on a
-- heat-ranked queue, Dan Dec 25 ~6:03pm).
--
-- The gap it closes: the batch queue had no durable per-series
-- state at all. The poll's "refreshed today" guard reads
-- price_history, which only the SoldComps chart refresh writes —
-- so a free-lane tick never sees its own refresh and re-fetches
-- the same heat-top series every 15 minutes, all day. This table
-- is the watermark both legs (and the on-demand slice, when it
-- lands) read and write: one row per (print, grade) series with
-- when it was last fetched and the newest sale date the fetch
-- covered. A series is due again only after its cadence tier's
-- interval has passed (hot daily, warm weekly, cold/tail monthly)
-- so a series fetched on-demand is skipped by the next batch tick
-- by the same rule, with no second store.
--
-- Number 053: verified free on current main (63103ea, Dec 26) —
-- main's highest migration is 050_bot_removed_at.sql; slice 1's
-- 052 soldcomps credit-guard migration was removed by the PR #153
-- revert, so 051/052 are unclaimed and 053 does not collide.
-- Apply any time after 050. In the Neon SQL Editor, paste this
-- whole file and run it. It is safe to run twice: every statement
-- is IF NOT EXISTS. No real user data is created here.
--
-- Code reads and writes this table best-effort (the same degrade
-- pattern as the migration 039 cancel columns and the 050
-- bot-removed column), so the site keeps working until this is
-- applied — a pre-053 database simply has no watermark, and every
-- series reads as never-refreshed (due) until the first fetch
-- records it.

CREATE TABLE IF NOT EXISTS series_refresh_state (
  series_key TEXT PRIMARY KEY,
  last_refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sold_at_seen TIMESTAMPTZ,
  tier TEXT NOT NULL DEFAULT 'cold',
  refresh_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS series_refresh_state_due_idx
  ON series_refresh_state (last_refreshed_at);
