-- 054: Discord-import provenance — channel id on listings.
--
-- Migration 011 gave listings source_guild_id + source_message_id, but
-- never a source_channel_id: the channel only lives in
-- discord_imports.channel_id (the link of record). The listing page's
-- "Imported from Discord" chip needs the channel id to resolve the
-- channel name, so it is stamped on the row like its two siblings.
-- Safe to re-run: IF NOT EXISTS throughout, no backfill (pre-054 rows
-- resolve their channel from discord_imports at read time).
ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS source_channel_id TEXT;
