-- Charsi messages: on-site DM threads + counter-offers (Dec 25, 2026).
-- Apply after db/migrations/048_listings_feed_channel.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS / ON CONFLICT
-- DO NOTHING, and the backfill skips rows it already wrote. No real
-- user data is created here beyond the backfill below.
--
-- PART 1 — align the notification tables with the code (Dec 25,
-- 2026). The Neon column-list check (bf67bd15, ~3:29pm) found
-- production's notification tables were NEVER built from migration
-- 035, in any usable form:
--
-- notifications (production): id bigint, user_id UUID NOT NULL,
-- type, title, body, target_type, target_id, is_read, created_at,
-- image_url. NO link, NO ref_type, NO ref_id, and NO partial unique
-- index on (user_id, type, ref_type, ref_id).
--
-- notification_preferences (production): user_id UUID,
-- price_alerts, listing_alerts, digest_enabled, updated_at,
-- digest_cadence, digest_last_sent_at. NO discord_dm, NO email, NO
-- push, NO sms, NO muted_types.
--
-- The app's user ids are TEXT Discord snowflakes (users.id is TEXT,
-- e.g. '148966559056920577'), so every notifications insert dies
-- three independent ways (22P02 on user_id, 42703 on the missing
-- columns, 42P10 on the missing dedupe index) and every prefs read
-- dies on the missing columns. That is the whole outage: no bell,
-- no DM, no email, for offers or messages, while the offer/message
-- rows themselves store fine (different tables).
--
-- This section reshapes both tables to the schema the code already
-- expects. It is safe to run twice; existing rows are preserved
-- (notifications holds 0 rows), uuid values cast to text cleanly,
-- and the leftover old-design columns (target_type, target_id,
-- price_alerts, listing_alerts) are left alone — harmless, and
-- dropping them is riskier than keeping them.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link TEXT NOT NULL DEFAULT '';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS ref_type TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS ref_id TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS image_url TEXT;

-- user_id must hold TEXT snowflakes, not uuids (users.id is TEXT).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND column_name = 'user_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE notifications ALTER COLUMN user_id TYPE TEXT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notification_preferences'
      AND column_name = 'user_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE notification_preferences ALTER COLUMN user_id TYPE TEXT;
  END IF;
END $$;

-- Defaults, only where none exists yet: the code's inserts rely on
-- them (no id, is_read, or created_at is ever passed). The id
-- sequence is created only when the column has no default at all
-- (an identity column already has one).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND column_name = 'id' AND column_default IS NOT NULL
  ) THEN
    CREATE SEQUENCE IF NOT EXISTS notifications_id_seq;
    ALTER TABLE notifications ALTER COLUMN id SET DEFAULT nextval('notifications_id_seq');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND column_name = 'is_read' AND column_default IS NOT NULL
  ) THEN
    ALTER TABLE notifications ALTER COLUMN is_read SET DEFAULT FALSE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications'
      AND column_name = 'created_at' AND column_default IS NOT NULL
  ) THEN
    ALTER TABLE notifications ALTER COLUMN created_at SET DEFAULT now();
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_key
  ON notifications (user_id, type, ref_type, ref_id)
  WHERE ref_type IS NOT NULL AND ref_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx
  ON notifications (user_id, created_at DESC) WHERE is_read = FALSE;

ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS discord_dm BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS email BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS push BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS sms BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS muted_types TEXT[] NOT NULL DEFAULT '{}';
-- saveNotificationPreferences upserts ON CONFLICT (user_id), so the
-- column must be unique. The repo's 035 defines it as the primary
-- key; if production's copy lost that constraint, this restores it
-- (a duplicate row would fail loudly here instead of failing every
-- prefs save with 42P10 later).
CREATE UNIQUE INDEX IF NOT EXISTS notification_preferences_user_id_key ON notification_preferences (user_id);

ALTER TABLE user_alerts ADD COLUMN IF NOT EXISTS discord_dm_failures INT NOT NULL DEFAULT 0;
ALTER TABLE user_alerts ADD COLUMN IF NOT EXISTS last_dm_failure_at TIMESTAMPTZ;

-- PART 2 — on-site DM threads (Dec 25, 2026 — Dan: a live chat on
-- site between buyer and seller for a listing, with the bot notifying
-- by Discord DM + link). One thread per buyer/seller/listing triple.
-- Messages are private to the two people in the thread (plus the
-- platform admin, enforced in the routes, not by the tables).
-- Per-participant read state (buyer_last_read_at /
-- seller_last_read_at) is what the inbox badge counts — never the
-- global notification last_seen_at, which would mark every thread
-- read when any one is opened.
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_message_at TIMESTAMPTZ,
  buyer_last_read_at TIMESTAMPTZ,
  seller_last_read_at TIMESTAMPTZ,
  UNIQUE (listing_id, buyer_id, seller_id)
);

CREATE INDEX IF NOT EXISTS conversations_buyer_idx
  ON conversations (buyer_id, last_message_at DESC NULLS LAST, created_at DESC);
CREATE INDEX IF NOT EXISTS conversations_seller_idx
  ON conversations (seller_id, last_message_at DESC NULLS LAST, created_at DESC);
CREATE INDEX IF NOT EXISTS conversations_listing_idx
  ON conversations (listing_id, created_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS messages_conversation_idx
  ON messages (conversation_id, created_at ASC);

-- PART 3 — counter-offer history (Dec 25, 2026 — Dan: the seller
-- counters with a new amount, the buyer can accept, decline, or
-- counter back, and every step stays in the history with its
-- timestamp). The offers row keeps the CURRENT amount (updated on
-- each counter, status stays 'open'); this table is the audit trail:
-- one row per step, starting with the original offer itself (written
-- by createOffer). The notification dedupe key for a counter is the
-- event row id (ref_type 'offer_event'), never the offer id — two
-- counters on one offer must not dedupe each other away.
CREATE TABLE IF NOT EXISTS offer_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id UUID NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('buyer', 'seller')),
  kind TEXT NOT NULL CHECK (kind IN ('offer', 'counter', 'accepted', 'declined', 'withdrawn')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 50),
  message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS offer_events_offer_idx
  ON offer_events (offer_id, created_at ASC);

-- PART 4 — backfill: every inquiry already on file becomes the
-- first message of its buyer/seller/listing thread. The message
-- reuses the inquiry's id, so the backfill is exactly-once: a second
-- run finds the row and does nothing. Rows keep the inquiry's
-- created_at, so the thread history reads in the order it happened.
INSERT INTO conversations (listing_id, buyer_id, seller_id, created_at, last_message_at)
SELECT DISTINCT ON (i.listing_id, i.buyer_id, l.seller_id)
  i.listing_id, i.buyer_id, l.seller_id, MIN(i.created_at) OVER (PARTITION BY i.listing_id, i.buyer_id, l.seller_id), MAX(i.created_at) OVER (PARTITION BY i.listing_id, i.buyer_id, l.seller_id)
FROM inquiries i
JOIN listings l ON l.id = i.listing_id
ON CONFLICT (listing_id, buyer_id, seller_id) DO NOTHING;

INSERT INTO messages (id, conversation_id, sender_id, body, created_at)
SELECT i.id, c.id, i.buyer_id, i.message, i.created_at
FROM inquiries i
JOIN listings l ON l.id = i.listing_id
JOIN conversations c ON c.listing_id = i.listing_id AND c.buyer_id = i.buyer_id AND c.seller_id = l.seller_id
ON CONFLICT (id) DO NOTHING;
