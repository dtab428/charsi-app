-- Discord pull runs (spec §15.1, per-run stats — capacity trail).
--
-- One row per pull run, written best-effort at the end of every run
-- (including a run that fails partway, with partial counts + errors),
-- so the free-tier limits are watchable as servers join: at the
-- 15-minute pull cadence the table grows ~35k rows/year, no pruning
-- needed at this volume. The insert never fails the pull — see
-- recordPullRun in src/lib/discord-scrape-store.ts, which swallows
-- a missing table (migration not applied yet) and logs anything else.
--
-- skipped combines every skip reason (no card match, no price) — the
-- per-reason split stays in the cron output, not here. errors is one
-- entry per problem channel: {guild_id, channel_id, error, timeout}.
-- All statements are IF NOT EXISTS so the migration is safe to re-run.

CREATE TABLE IF NOT EXISTS discord_pull_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  servers_pulled INT,
  channels_pulled INT,
  messages_fetched INT,
  drafts_created INT,
  skipped INT,
  failed INT,
  duration_ms INT,
  errors JSONB NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS discord_pull_runs_run_at_idx
  ON discord_pull_runs (run_at DESC);
