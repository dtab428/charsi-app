-- Charsi Discord ecosystem, slice 17 — zero-friction seller
-- notification loop (spec §18.2 + §26 group B).
-- Apply after db/migrations/016_slice9_timestamp_photo.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- users: the single backend identity record (§18.1). One row per
-- Discord user who has signed into Charsi; the Discord user id IS
-- the user id, so there are no per-server user records and no
-- duplicate accounts. A seller with no row here has never signed
-- in — that is what "unregistered seller" means to the loop, and
-- the only thing the loop checks. The row is written (best-effort)
-- on every Discord OAuth callback, so signing in is the claim:
-- the author's drafts are already under their Discord id, and
-- after sign-in they own them on the site.
--
-- users.linked_identities (§22): future chat identities (a Reddit
-- username, a Telegram id) link onto this same user, never a second
-- account. Empty today — the linking UI is not built in this slice,
-- the column just keeps one-user-one-Discord-id from being baked in.
--
-- user_guilds: the enlisted servers this user shares with Charsi
-- (§26 B4), refreshed at every Discord sign-in from the OAuth
-- `guilds` scope intersected with discord_servers. Only enlisted
-- servers are recorded — the bot's presence in a server is not
-- consent, and a server that never opted in never appears here.
-- Powers the multi-server sign-in view on the account page: a
-- member in several enlisted servers sees all of them.
--
-- seller_pings: one row per seller-interest DM the loop sent, the
-- dedupe for the DM itself. An offer pings once per offer (the
-- offer id is the ref); a blocked purchase attempt pings once per
-- listing per buyer. A failed DM deletes its row, so a later
-- attempt can retry — the same rule as the slice-8 wishlist DMs
-- (a failed DM is logged, not recorded). Code reads these tables
-- best-effort: before this migration is applied, every seller reads
-- as "registration unknown" and the loop sends nothing, so no
-- registered seller is ever DM'd by mistake.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  linked_identities JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS user_guilds (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS seller_pings (
  kind TEXT NOT NULL CHECK (kind IN ('offer', 'purchase')),
  ref_id TEXT NOT NULL,
  listing_id UUID NOT NULL,
  seller_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref_id)
);

CREATE INDEX IF NOT EXISTS seller_pings_seller_idx
  ON seller_pings (seller_id, sent_at DESC);
