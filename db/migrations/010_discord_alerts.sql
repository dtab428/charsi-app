-- Charsi Discord bot, slice 1 — DM alert channel.
-- Apply after db/migrations/009_payments.sql. In the Neon SQL Editor,
-- paste this whole file and run it. It is safe to run twice: every
-- statement is IF NOT EXISTS. No real user data is created here.
--
-- user_alerts.channel is where a user's listing alerts go: 'email' is
-- the historic behavior (one ReSend summary email per cron run),
-- 'discord' sends one DM from the Charsi bot instead, 'both' sends
-- both. The code reads 'email' when the column is missing, so the cron
-- keeps working until this migration is applied — the channel choice
-- just cannot be saved before then.
-- discord_dm_failures counts consecutive failed DM sends for the user;
-- the cron stops trying DMs at 3 (DISCORD_DM_MAX_FAILURES) until the
-- user re-saves their alert settings, which resets the count to 0.
-- last_dm_failure_at records the most recent failure for debugging.

ALTER TABLE user_alerts
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'email'
    CHECK (channel IN ('email', 'discord', 'both'));

ALTER TABLE user_alerts
  ADD COLUMN IF NOT EXISTS discord_dm_failures INT NOT NULL DEFAULT 0;

ALTER TABLE user_alerts
  ADD COLUMN IF NOT EXISTS last_dm_failure_at TIMESTAMPTZ;
