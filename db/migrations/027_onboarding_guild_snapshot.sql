-- Charsi platform — server-owner onboarding, slice §35
-- (spec §35). Apply after db/migrations/026 (slices 18/19, unmerged
-- PRs, used 025/026) — this is 027. In the Neon SQL Editor, paste
-- this whole file and run it. Safe to run twice.
--
-- 1. user_discord_guilds — the snapshot of a user's Discord servers
--    taken at every sign-in (Discord /users/@me/guilds, `guilds`
--    scope, slice 17). The user access token is NOT stored — the
--    sign-in is the only moment Charsi can see the list — so the
--    /servers/join picker reads this snapshot instead of calling
--    Discord per visit. A row is refreshed on the next sign-in; a
--    user who last signed in before this migration sees an empty
--    picker and is asked to sign in again.
--
--    Only the fields the picker needs are kept: name + icon for the
--    row, is_owner + permissions for the owner/manager badge and the
--    Manage Server filter (MANAGE_GUILD = 0x20). No duplicate
--    identity: the Discord user id is the key, same as `users`.
--
-- 2. stripe_customer_id on discord_servers — the Stripe customer the
--    $19/month subscription is billed to (test mode only, §17.4).
--    stripe_subscription_id already exists (migration 020); the
--    webhook records subscription state from it.
--
-- Stripe TEST MODE ONLY. No live payments anywhere in this slice —
-- the dispute / chargeback design (§17.4) is still open.

CREATE TABLE IF NOT EXISTS user_discord_guilds (
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  icon TEXT,
  is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  permissions BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, guild_id)
);

CREATE INDEX IF NOT EXISTS user_discord_guilds_user_idx
  ON user_discord_guilds (user_id);

-- The Stripe customer billed for this server's subscription
-- (test mode only). Set by POST /api/servers/[guildId]/subscription.
ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT;
