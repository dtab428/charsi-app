-- Charsi platform, slice 11 — per-server storefronts (spec §16.3, §19.3, §26 A).
-- Apply after db/migrations/016_slice9_timestamp_photo.sql (and after 017/018
-- when those land — this file only touches discord_servers, so order against
-- them does not matter). In the Neon SQL Editor, paste this whole file and
-- run it. It is safe to run twice: every statement is IF NOT EXISTS /
-- ON CONFLICT.
--
-- Guild-config decision (slice 11): the tenant record IS the existing
-- discord_servers row (migration 011) — extended in place, NOT a new
-- `tenants`/`guild_config` table. One row per guild already exists, it is
-- already the per-guild opt-in record the scrape and the marketplace filter
-- read, and a 1:1 side table would be a join with no benefit. The new
-- columns are the §19.3 guild-config object:
--   monitored channel IDs — already live in discord_channels (migration 011)
--   role-gating rules — role_gating JSONB ({staff_role_ids, verified_seller_role_id, can_list_role_ids})
--   branding / storefront settings — branding JSONB ({banner_url, icon_url, primary_color, accent_color, theme})
--   active vertical schema — vertical (default 'pokemon_cards')
--   billing / SaaS status — billing_status + pilot_started_at
--   storefront opt-in — storefront_enabled (a server can be scrape-enabled
--     without a public storefront, and vice versa)
--   owner — owner_id, the Discord user id that enlisted the server
--
-- Billing (spec §17.3, decided Dec 22): free 30-day pilot, then $19/month
-- server subscription + 1% per sale through Charsi. Members never pay.
-- This slice stores the status only — no payment collection, no Stripe
-- subscription calls. That is slice 12. Stripe stays test mode only.
--
-- Test server (guild 1169678288780804176, "dan's server 2") is grandfathered
-- as already paying/enlisted (spec §17): the seed row below gives it a
-- storefront without re-running sign-up. The code carries the same default
-- (src/lib/guild-config.ts TEST_SERVER_GUILD_ID) so the storefront exists
-- even before this migration is pasted into Neon.

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS owner_id TEXT;

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS categories TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS categories_source TEXT NOT NULL DEFAULT 'auto'
    CHECK (categories_source IN ('declared', 'auto'));

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS vertical TEXT NOT NULL DEFAULT 'pokemon_cards';

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS branding JSONB NOT NULL DEFAULT '{}';

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS role_gating JSONB NOT NULL DEFAULT '{}';

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'pilot'
    CHECK (billing_status IN ('pilot', 'active', 'past_due', 'cancelled'));

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS pilot_started_at TIMESTAMPTZ;

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS storefront_enabled BOOLEAN NOT NULL DEFAULT TRUE;

-- Grandfather the test server: enlisted, storefront live, billing 'active'
-- (treated as already paying). Categories stay auto-detected — the server
-- never went through sign-up, so nothing was declared.
INSERT INTO discord_servers (guild_id, name, enabled, storefront_enabled, billing_status, vertical, categories_source)
VALUES ('1169678288780804176', 'dan''s server 2', TRUE, TRUE, 'active', 'pokemon_cards', 'auto')
ON CONFLICT (guild_id) DO UPDATE
  SET storefront_enabled = TRUE,
      billing_status = 'active';
