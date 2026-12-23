-- Test-server onboarding seed (spec §35, §38.2) — paste into the Neon SQL
-- Editor and run. Safe to run twice: every statement is IF NOT EXISTS /
-- ON CONFLICT.
--
-- What this does for Dan's test server ("dan's server 2", guild
-- 1169678288780804176), which migration 019 already grandfathered as
-- enlisted with a live storefront and billing 'active':
--   1. Opts in the test trade channel (1584680973507891260, kind 'both')
--      so the slice-7 pull actually reads it — the channel row is the
--      piece that was missing. (The seed lines in migration 011 were
--      comments, never run.)
--   2. Records Dan as the server owner (owner_id) so the account page
--      shows "Your server" with the Owner badge. NEEDS DAN'S DISCORD
--      USER ID: replace <DAN_DISCORD_USER_ID> below with it (right-click
--      his name in Discord -> Copy User ID). Nothing else in this file
--      needs a value from Dan.
--   3. Records Dan's membership (user_guilds) so the server shows in his
--      account even before the next sign-in refresh.
--   4. Stamps pilot_started_at so the pilot math has a start date.
--
-- This file is the seed only — the code carries the same defaults
-- (src/lib/guild-config.ts TEST_SERVER_GUILD_ID / testServerDefault) so
-- the storefront exists even before this is pasted.

-- 1. Opt in the test channel.
INSERT INTO discord_channels (guild_id, channel_id, kind, enabled)
VALUES ('1169678288780804176', '1584680973507891260', 'both', TRUE)
ON CONFLICT (channel_id) DO UPDATE
  SET enabled = TRUE,
      guild_id = EXCLUDED.guild_id,
      kind = EXCLUDED.kind;

-- 2. Owner + pilot start on the grandfathered guild row.
--    Replace <DAN_DISCORD_USER_ID> with Dan's Discord user id first.
UPDATE discord_servers
SET owner_id = '<DAN_DISCORD_USER_ID>',
    pilot_started_at = COALESCE(pilot_started_at, now())
WHERE guild_id = '1169678288780804176';

-- 3. Membership row so the account page lists it.
--    Replace <DAN_DISCORD_USER_ID> with Dan's Discord user id first.
INSERT INTO users (id, name)
VALUES ('<DAN_DISCORD_USER_ID>', 'Dan')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_guilds (user_id, guild_id)
VALUES ('<DAN_DISCORD_USER_ID>', '1169678288780804176')
ON CONFLICT (user_id, guild_id) DO NOTHING;
