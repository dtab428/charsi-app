import { normalize } from "./parse";

/**
 * Community nicknames as searchable card aliases (Dec 25, 2026, Dan on
 * a voice call): some cards are known to the hobby by a name The
 * Pokémon Company never gave them — "Moonbreon" is the Umbreon VMAX
 * from Evolving Skies, "Bubble Mew" is the Mew ex from Paldean Fates.
 * Typing the nickname must bring up the card, in site search, in the
 * Discord import matcher, and in the bot's card lookups.
 *
 * This module is client-safe and synchronous on purpose: the resolver
 * (resolveText) is a pure sync function used by the desk, the import
 * matcher, and the bot, so it cannot await a database. SEEDED_ALIASES
 * is the runtime list those paths match against. The database table
 * (migration 041) is the durable store of record and mirrors this seed
 * exactly; `loadCardAliases()` in card-alias-store.ts reads it for
 * async callers (the /api/resolve route) and merges DB rows over the
 * seed. A nickname added to the DB only — without a seed entry here —
 * reaches the resolve API but not the sync matcher/bot paths until the
 * seed is updated; keep the two in sync when adding nicknames.
 */

export type CardAlias = {
  /** Display form, e.g. "Moonbreon". */
  alias: string;
  /** normalize(alias) — the match key, e.g. "moonbreon". */
  aliasNormalized: string;
  /** Catalog card id, e.g. "swsh7-215". */
  cardId: string;
  /** Where the nickname comes from, e.g. "community". */
  source: string;
  /** True only when the nickname → exact print mapping was verified. */
  verified: boolean;
};

/**
 * The seed. Every entry was verified Dec 25, 2026 against the catalog
 * AND a web check before it was added — exact print, exact number.
 * Never add a nickname from memory: verify the print first.
 *
 * - Moonbreon → Umbreon VMAX 215/203, Evolving Skies, KEIICHIRO ITO
 *   alt art (catalog swsh7-215). UltraBall nicknames + TCGCharts
 *   ("Also known as Moonbreon").
 * - Bubble Mew → Mew ex 232/091, Paldean Fates, Special Illustration
 *   Rare, USGMEN (catalog sv4pt5-232). UltraBall nicknames + Double
 *   Holo. Note: 232/091 is the number — 151 is the Pokédex number.
 * - Van Gogh Pikachu → Pikachu with Grey Felt Hat 85/224, SV Black
 *   Star Promos (catalog svp-85). UltraBall + Cardmarket nicknames.
 * - Grey Felt Hat Pikachu → same card (the UltraBall "also" name).
 * - Lovebirds → Latias & Latios-GX 170/181, Team Up (catalog sm9-170).
 *   UltraBall nicknames.
 * - Rainbow Charizard → Charizard VMAX 74/73, Champion's Path
 *   (catalog swsh35-74). UltraBall nicknames.
 *
 * Deliberately NOT seeded: "Chonkachu". It is used for both Pikachu
 * VMAX prints that share the art — 044/185 (UltraBall, Double Holo,
 * TCGplayer) and the rainbow 188/185 (Pokémon Dungeon, CardChasers) —
 * so it does not map to exactly one print. Leave it out until Dan
 * picks which print it means.
 */
export const SEEDED_ALIASES: CardAlias[] = [
  { alias: "Moonbreon", aliasNormalized: "moonbreon", cardId: "swsh7-215", source: "community", verified: true },
  { alias: "Bubble Mew", aliasNormalized: "bubble mew", cardId: "sv4pt5-232", source: "community", verified: true },
  { alias: "Van Gogh Pikachu", aliasNormalized: "van gogh pikachu", cardId: "svp-85", source: "community", verified: true },
  { alias: "Grey Felt Hat Pikachu", aliasNormalized: "grey felt hat pikachu", cardId: "svp-85", source: "community", verified: true },
  { alias: "Lovebirds", aliasNormalized: "lovebirds", cardId: "sm9-170", source: "community", verified: true },
  { alias: "Rainbow Charizard", aliasNormalized: "rainbow charizard", cardId: "swsh35-74", source: "community", verified: true },
];

export type AliasMatch = {
  alias: CardAlias;
  /** True when the query was a typo of the nickname, not the nickname itself. */
  fuzzy: boolean;
  /** "moonbrean → moonbreon" when fuzzy, for the corrections line. */
  correction?: string;
};

function aliasDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = current[0] ?? i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length] ?? max + 1;
}

/**
 * Match a normalized phrase against the alias list. Exact first; then
 * a typo-tolerant fuzzy match (distance 1, or 2 for phrases of 8+
 * characters, same first letter, unique best — a tie is no match).
 * Case-insensitive and punctuation-insensitive via normalize().
 */
export function findAlias(aliases: CardAlias[], phrase: string): AliasMatch | null {
  const normalized = normalize(phrase);
  if (!normalized) return null;
  const exact = aliases.find((entry) => entry.aliasNormalized === normalized);
  if (exact) return { alias: exact, fuzzy: false };
  const cap = normalized.length >= 8 ? 2 : 1;
  let best: { entry: CardAlias; distance: number } | null = null;
  let runner = cap + 1;
  for (const entry of aliases) {
    if (!entry.aliasNormalized.startsWith(normalized[0] ?? "")) continue;
    if (Math.abs(entry.aliasNormalized.length - normalized.length) > cap) continue;
    const distance = aliasDistance(normalized, entry.aliasNormalized, cap);
    if (distance === 0 || distance > cap) continue;
    if (!best || distance < best.distance) {
      runner = best ? best.distance : runner;
      best = { entry, distance };
    } else if (distance < runner) {
      runner = distance;
    }
  }
  if (!best || best.distance === runner) return null;
  return {
    alias: best.entry,
    fuzzy: true,
    correction: `${normalized} → ${best.entry.aliasNormalized}`,
  };
}

/** Display nicknames for a card, e.g. ["Moonbreon"]. Empty when none. */
export function aliasesForCard(cardId: string, aliases: CardAlias[] = SEEDED_ALIASES): string[] {
  return aliases.filter((entry) => entry.cardId === cardId).map((entry) => entry.alias);
}
