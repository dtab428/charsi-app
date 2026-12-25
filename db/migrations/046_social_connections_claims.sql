-- Social account connections + claim queue (spec §36, Dan Dec 25 ~01:20am).
-- Apply after db/migrations/035_slice22_notifications.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- One Charsi user is one Discord id (users.id, migration 018). Social
-- identities link onto that row — never a second account. Migration 018
-- reserved users.linked_identities JSONB for this; this table is the
-- source of truth and supersedes it (the JSONB column is left untouched
-- for compatibility).
--
-- NO OAuth tokens are stored anywhere in this migration. Verification is
-- by claim code (a code the seller posts publicly on the account), not
-- by keeping a login — there is no token custody decision yet.
--
-- connected_accounts: one row per (user, provider, handle). A handle is
-- unique per provider across the platform: one handle belongs to one
-- Charsi user; a second user connecting the same handle is rejected
-- (first claim wins; disputes go to Dan).
--
-- social_finds: one row per post Charsi has seen offering a card for
-- sale on a social source. Unique on (source, source_post_id): the same
-- post found twice is one row, forever. An unclaimed find is NEVER a
-- listing and is never attributed to anyone — it becomes a listing only
-- through a claim (verified connected account matching the author
-- handle, or admin approval of a pending_review claim), and the claim
-- creates a DRAFT under the claimer's Discord id.
--
-- social_collector_runs: one row per collector run per source, so a dead
-- collector is obvious (the "never lose eyes" rule).

CREATE TABLE IF NOT EXISTS connected_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('reddit', 'instagram', 'x', 'facebook', 'ebay')),
  handle TEXT NOT NULL,
  display_handle TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
  claim_code TEXT NOT NULL DEFAULT '',
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ,
  last_checked_at TIMESTAMPTZ,
  UNIQUE (provider, handle)
);

CREATE INDEX IF NOT EXISTS connected_accounts_user_idx
  ON connected_accounts (user_id, provider);

CREATE TABLE IF NOT EXISTS social_finds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL CHECK (source IN ('reddit', 'instagram', 'x', 'facebook', 'ebay', 'discord')),
  source_post_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  author_user_id TEXT,
  card_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  price_cents INTEGER,
  status TEXT NOT NULL DEFAULT 'unclaimed'
    CHECK (status IN ('unclaimed', 'claimed', 'pending_review', 'dismissed', 'expired')),
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  listing_id UUID,
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  found_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, source_post_id)
);

CREATE INDEX IF NOT EXISTS social_finds_author_idx
  ON social_finds (source, lower(author_handle), found_at DESC);
CREATE INDEX IF NOT EXISTS social_finds_status_idx
  ON social_finds (status, found_at DESC);
CREATE INDEX IF NOT EXISTS social_finds_card_idx
  ON social_finds (card_id, found_at DESC) WHERE card_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS social_collector_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  fetched INTEGER NOT NULL DEFAULT 0,
  new_finds INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  sales_recorded INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed', 'walled'))
);

CREATE INDEX IF NOT EXISTS social_collector_runs_source_idx
  ON social_collector_runs (source, started_at DESC);
