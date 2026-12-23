-- Charsi platform — Discord server seller-role badges
-- (spec §30 Half 3, confirmed by Dan Dec 22 ~11:57pm). Apply after
-- db/migrations/028_discord_pull_runs.sql. In the Neon SQL Editor,
-- paste this whole file and run it. Safe to run twice.
--
-- The badge is a REAL Discord property, not a Charsi invention:
-- a server sets seller roles (gold / silver / bronze) on its members
-- in Discord itself; Charsi reads that property from the Discord API
-- (member roles) and shows it. A role badge is earned standing
-- imported from the server — it is never sold, and it is always
-- labeled by the source server, like imported reputation (§30).
--
-- Why the slice-12 `seller_badges` table (migration 020) cannot carry
-- this: that table is one row per user (PRIMARY KEY user_id) for the
-- Charsi-side badge (account age + attestation). A role badge is per
-- user PER SERVER, with a tier that comes from a server's own roles,
-- so it needs its own tables. The two badge sources stay separate in
-- the UI — the slice-12 "✓ Seller badge" and a role badge such as
-- "◆ Gold seller · dan's server 2" are never merged into one line.
--
-- How the mapping works (src/lib/role-badges.ts):
--   1. Explicit mapping rows in `server_role_badges` (role id → tier),
--      set by a server owner/mod through
--      POST /api/servers/[guildId]/role-badges. This is the
--      configurable mapping — role names differ by server, so no
--      server's names are hardcoded.
--   2. Name fallback when no explicit row matches: a role whose name
--      contains a tier word (gold / silver / bronze) AND a seller
--      word (seller / trader) maps to that tier. A role named
--      "Gold Seller" in any server just works, with no config step.
--   3. One badge per user per server — the highest tier wins when a
--      member holds several matching roles.
-- `user_role_badges` is the resolved snapshot: `syncRoleBadgesForUser`
-- reads the member's roles from Discord and refreshes it. A listing
-- page re-syncs a seller's snapshot only when the last check is over
-- an hour old (`user_role_badge_checks`); the account page has a
-- Refresh button that syncs on demand. Nothing here ever writes to
-- Discord — roles are only read.

-- Explicit per-server role → tier mapping. role_name is stored for
-- display in the server settings; matching is by role_id, so a role
-- rename never breaks the mapping.
CREATE TABLE IF NOT EXISTS server_role_badges (
  guild_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  role_name TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('gold', 'silver', 'bronze')),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, role_id)
);

-- Resolved role badges, one per user per server (highest tier wins).
-- server_name is denormalized from discord_servers at sync time so a
-- listing page can label the badge without a join. checked_at is the
-- last successful Discord read for this (user, guild).
CREATE TABLE IF NOT EXISTS user_role_badges (
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('gold', 'silver', 'bronze')),
  role_id TEXT NOT NULL,
  role_name TEXT NOT NULL,
  server_name TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, guild_id)
);

-- Last Discord check per (user, guild), badge or not — so a seller
-- with no matching role is not re-read from Discord on every listing
-- view. Rows are written by the same sync that writes
-- user_role_badges; a missing row means "never checked".
CREATE TABLE IF NOT EXISTS user_role_badge_checks (
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, guild_id)
);

CREATE INDEX IF NOT EXISTS idx_user_role_badges_user ON user_role_badges (user_id);
CREATE INDEX IF NOT EXISTS idx_server_role_badges_guild ON server_role_badges (guild_id);
