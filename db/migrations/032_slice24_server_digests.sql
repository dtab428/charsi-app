-- Server digests (spec §27, slice 24).
--
-- server_digests: one row per server per period. summary, highlights and
-- notes are the Gemini output, validated against the messages in the
-- window before storage (see src/lib/server-digest.ts); stats are counts
-- from Charsi's own tables, never invented. The UNIQUE keeps generation
-- idempotent: a second run for the same period is a no-op read, so the
-- daily cron and the on-demand page backfill can never double-generate.
--
-- Highlights are stored inline as JSONB so the notification feed (§25,
-- slice 22, not built yet) can consume them later without a new table:
--   { kind: 'first-ever' | 'top-listing' | 'top-sale' | 'most-discussed',
--     title, detail, message_id, channel_id, author_id, author_name,
--     listing_id }
-- Notes are the "needs verification" flags, never verdicts:
--   { text, message_id, channel_id }
-- Stats: { messages, channels, new_listings, sold_listings }.
--
-- discord_imports gains author_name so digests and content search can
-- attribute a post to its author by name. The pull already computes the
-- display name (messageToTradePost); older rows keep NULL and fall back
-- to the author id, with a best-effort Discord lookup at generation
-- time (see fetchDiscordUsername in src/lib/discord.ts).
--
-- Reddit digests (§27, "Reddit is next") are NOT in this migration: they
-- ride on the Reddit official OAuth API fix, which is not built yet.
-- All statements are IF NOT EXISTS so the migration is safe to re-run.

CREATE TABLE IF NOT EXISTS server_digests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES discord_servers (guild_id),
  period TEXT NOT NULL CHECK (period IN ('daily', 'weekly', 'monthly')),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  highlights JSONB NOT NULL DEFAULT '[]',
  notes JSONB NOT NULL DEFAULT '[]',
  stats JSONB NOT NULL DEFAULT '{}',
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (guild_id, period, period_start)
);

CREATE INDEX IF NOT EXISTS server_digests_guild_period_idx
  ON server_digests (guild_id, period, period_start DESC);

ALTER TABLE discord_imports ADD COLUMN IF NOT EXISTS author_name TEXT;
