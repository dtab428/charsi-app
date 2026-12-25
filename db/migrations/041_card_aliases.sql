-- Community nicknames as searchable card aliases (Dec 25, 2026,
-- Dan on a voice call): some cards are known to the hobby by a name
-- The Pokémon Company never gave them — "Moonbreon" is the Umbreon
-- VMAX from Evolving Skies, "Bubble Mew" is the Mew ex from Paldean
-- Fates. Typing the nickname must bring up the card, in site search,
-- the Discord import matcher, and the bot's card lookups.
--
-- Apply after db/migrations/040_fake_watch.sql. Safe to run twice:
-- every statement is IF NOT EXISTS / guarded, and the seed uses
-- ON CONFLICT DO NOTHING.
--
-- Number 041: 040 is the fake-watch table (staged, unmerged);
-- 039 is subscription cancel; 038 is the notification image URL;
-- 037 is claimed by both the Discord backfill and the social
-- connections claims; 036 is ticket automation (merged PR #73).
--
-- Neon: paste this whole file in the SQL Editor and run it. Until it
-- is applied, the resolver falls back to the verified seed baked into
-- src/lib/card-aliases.ts, so search never breaks — the table is the
-- durable store of record and the source for future nicknames added
-- without a code change (the /api/resolve route reads it; the sync
-- matcher and bot paths use the seed, so keep the two in sync).
--
-- card_aliases: one row per nickname. One card can have several
-- nicknames (Van Gogh Pikachu AND Grey Felt Hat Pikachu both point at
-- svp-85); a nickname maps to exactly one card/print
-- (alias_normalized is UNIQUE). "Chonkachu" is deliberately NOT
-- seeded: it is used for both Pikachu VMAX prints that share the art
-- (044/185 and the rainbow 188/185), so it has no single print.
-- verified is TRUE only for nicknames checked against the catalog
-- AND a web source before seeding. Never invent a nickname.

CREATE TABLE IF NOT EXISTS card_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alias TEXT NOT NULL,
  alias_normalized TEXT NOT NULL UNIQUE,
  card_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'community',
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS card_aliases_card_id_idx ON card_aliases (card_id);

-- Seed: every row verified Dec 25, 2026 (catalog id + web source).
-- Moonbreon → Umbreon VMAX 215/203, Evolving Skies (swsh7-215).
-- Bubble Mew → Mew ex 232/091, Paldean Fates (sv4pt5-232) — 232 is
-- the number; 151 is the Pokédex number.
-- Van Gogh Pikachu / Grey Felt Hat Pikachu → Pikachu with Grey Felt
-- Hat 85/224, SV Black Star Promos (svp-85).
-- Lovebirds → Latias & Latios-GX 170/181, Team Up (sm9-170).
-- Rainbow Charizard → Charizard VMAX 74/73, Champion's Path (swsh35-74).
INSERT INTO card_aliases (alias, alias_normalized, card_id, source, verified) VALUES
  ('Moonbreon', 'moonbreon', 'swsh7-215', 'community', TRUE),
  ('Bubble Mew', 'bubble mew', 'sv4pt5-232', 'community', TRUE),
  ('Van Gogh Pikachu', 'van gogh pikachu', 'svp-85', 'community', TRUE),
  ('Grey Felt Hat Pikachu', 'grey felt hat pikachu', 'svp-85', 'community', TRUE),
  ('Lovebirds', 'lovebirds', 'sm9-170', 'community', TRUE),
  ('Rainbow Charizard', 'rainbow charizard', 'swsh35-74', 'community', TRUE)
ON CONFLICT (alias_normalized) DO NOTHING;
