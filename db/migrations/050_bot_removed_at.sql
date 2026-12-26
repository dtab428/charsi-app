-- Bot-removed marking (My servers flow, Dan Dec 25 ~3:52pm): when the
-- Charsi bot is kicked from a Discord server (or the server is
-- deleted), Charsi must notice and mark the server instead of
-- silently keeping it listed as live. The pull (15-min cron) probes
-- the guild when a channel read fails and stamps this column; the
-- My servers page shows the server as "Bot removed" with a re-add
-- link, and the storefront shows a banner. Re-enlisting clears it
-- (the enlist check just proved the bot is back in the guild).
--
-- Number 050: 049 is conversations_messages. Apply any time after
-- 049. In the Neon SQL Editor, paste this whole file and run it. It
-- is safe to run twice: every statement is IF NOT EXISTS. No real
-- user data is created here.
--
-- Code reads and writes this column best-effort (the same degrade
-- pattern as the migration 039 cancel columns in
-- src/lib/guild-config.ts), so the site keeps working until this is
-- applied — a pre-050 database simply never marks a server
-- bot-removed, and the My servers page falls back to a live
-- guild-presence check per server.

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS bot_removed_at TIMESTAMPTZ;
