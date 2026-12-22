-- Charsi Discord ecosystem, slice 7 — channel scrape → draft listings.
-- Apply after db/migrations/010_discord_alerts.sql. In the Neon SQL Editor,
-- paste this whole file and run it. It is safe to run twice: every
-- statement is IF NOT EXISTS. No real user data is created here.
--
-- discord_servers: servers the bot is in and allowed to scrape. A server
-- that never opts in is never read — the bot's presence in a server is
-- not consent to scrape it.
-- discord_channels: which channels to pull, and the high-water mark
-- (last_message_id) so each pull only reads messages after the last one
-- seen. kind is 'trade', 'sell', or 'both'.
-- discord_imports: dedupe + the link from a Discord message to its draft
-- listing. message_text is the raw post text, shown beside the match in
-- the Trades tab so the author can fix a bad read. status is 'draft'
-- when a draft listing was created, 'skipped' when the post named no
-- card or no price, 'failed' when drafting threw.
-- listings gains source_guild_id / source_message_id so the marketplace
-- can filter to one Discord server. The code reads them only when a
-- server filter is set, and writes them best-effort, so the site keeps
-- working until this migration is applied.
--
-- Seeding a channel (Dan's step, after the bot is in the server):
-- the channel id comes from Discord with Developer Mode on — right-click
-- the channel → Copy Channel ID. Then run:
--
--   INSERT INTO discord_servers (guild_id, name) VALUES ('1169678288780804176', 'dan''s server 2')
--   ON CONFLICT (guild_id) DO NOTHING;
--   INSERT INTO discord_channels (guild_id, channel_id, kind) VALUES ('1169678288780804176', '<channel id>', 'both')
--   ON CONFLICT (channel_id) DO NOTHING;
--
-- The bot also needs View Channel + Read Message History in that
-- channel, and the Message Content intent on in the Developer Portal
-- (Bot page) — without the intent, messages come back with empty
-- content and nothing drafts.

CREATE TABLE IF NOT EXISTS discord_servers (
  guild_id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS discord_channels (
  guild_id TEXT NOT NULL REFERENCES discord_servers (guild_id),
  channel_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'both' CHECK (kind IN ('trade', 'sell', 'both')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_message_id TEXT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS discord_imports (
  message_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  listing_id TEXT REFERENCES listings (id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'skipped', 'failed')),
  message_text TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS source_guild_id TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS source_message_id TEXT;
