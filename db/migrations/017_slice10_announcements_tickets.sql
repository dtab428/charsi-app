-- Charsi Discord ecosystem, slice 10 — sales announcements + support
-- tickets + unified reputation score (spec §15.4, §16.2, §19.3).
-- Apply after db/migrations/016_slice9_timestamp_photo.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- tickets: the support queue. A ticket is opened from Discord (/ticket,
-- or the "open a ticket" button on an /ask reply the bot could not
-- answer) or from the web (POST /api/tickets). listing_id / order_id
-- are optional links — a general question has neither. The bot NEVER
-- closes a ticket and NEVER promises a refund on its own, and this
-- slice has NO auto-replies: replies are written by Dan (manual).
-- ticket_replies: the manual replies on a ticket, reporter or support
-- admin only. No row is ever written by the bot in this slice.
-- support_admins: who may work the queue (list all tickets, assign,
-- reply, close). Dan's Discord user id goes here — one row per admin:
--
--   INSERT INTO support_admins (user_id) VALUES ('<dan's discord id>')
--   ON CONFLICT (user_id) DO NOTHING;
--
-- Until a row exists, the queue lists only a reporter's own tickets;
-- the reporter, the seller of a linked listing, and the parties of a
-- linked order can always see their own ticket.
-- user_preferences: per-user prefs. announce_seller_name is the
-- announcement consent (spec §15.4): FALSE by default, so a sale
-- announcement names the card + price and never the seller until the
-- seller opts in on the account page.
-- discord_servers gains the guild config for announcements + welcome:
-- announcements_channel_id (null = announcements disabled for that
-- server; nothing is ever announced until a channel is configured),
-- welcome_channel_id / welcome_message / welcome_enabled (OFF by
-- default; the welcome message posts to a channel, never a DM).
-- Charsi's own server does not exist yet (Dan creates it) — the real
-- server wiring is his step; this works in "dan's server 2" with a
-- test channel configured the same way slice 7 seeded its pull
-- channel:
--
--   UPDATE discord_servers SET announcements_channel_id = '<channel id>'
--    WHERE guild_id = '1169678288780804176';
--
-- Reputation (spec §19.3) needs NO new table: it is computed from
-- data Charsi already has — orders (completed sales, disputes,
-- refunds), the Discord snowflake in the user id (account age), and
-- server roles read live from Discord. See src/lib/reputation.ts.

CREATE TABLE IF NOT EXISTS tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id TEXT NOT NULL,
  reporter_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  listing_id TEXT REFERENCES listings (id),
  order_id UUID REFERENCES orders (id),
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'discord', 'ask')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'closed')),
  assignee_id TEXT,
  assignee_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS tickets_reporter_idx ON tickets (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tickets_status_idx ON tickets (status, created_at DESC);

CREATE TABLE IF NOT EXISTS ticket_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ticket_replies_ticket_idx ON ticket_replies (ticket_id, created_at ASC);

CREATE TABLE IF NOT EXISTS support_admins (
  user_id TEXT PRIMARY KEY,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY,
  announce_seller_name BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS announcements_channel_id TEXT;

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS welcome_channel_id TEXT;

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS welcome_message TEXT;

ALTER TABLE discord_servers
  ADD COLUMN IF NOT EXISTS welcome_enabled BOOLEAN NOT NULL DEFAULT FALSE;
