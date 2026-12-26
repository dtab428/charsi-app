import { normalize } from "./parse";
import type { CatalogCard, CatalogSet } from "./types";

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
 *
 * One nickname is NOT a list entry: "Gold Star" names the whole ★
 * class, so findGoldStarAlias() below is a general rule keyed off the
 * ★ marker — "Gold Star Espeon", "Gold Star Charizard", any ★ card,
 * present or future.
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

/**
 * "Gold Star" is a community nickname for the whole ★ class (Dec 25,
 * Dan on a voice call): "Gold Star Espeon" is Espeon ★, "Gold Star
 * Charizard" is Charizard ★, and so on for every ★ card. It is a
 * GENERAL rule keyed off the ★ marker in the catalog name — never a
 * per-card list, so a future ★ print works the day it lands in the
 * catalog. The nickname is the "gold star" prefix (or suffix —
 * "espeon gold star", the way Discord posts write it) plus the card's
 * name; "goldstar" written as one word means the same, and the ★ glyph
 * itself normalizes to the same words, so "Espeon ★" takes this path
 * too. A trailing stage word ("gold star charizard ex") is not part
 * of the name and is stripped, the way aliasForLine strips it for
 * seeded nicknames. Two ★ prints share one name (Umbreon ★: POP
 * Series 5 #17 and the Celebrations Classic Collection reprint) — the
 * nickname means the original print, so the earliest release wins.
 * When the name still doesn't pick exactly one card, there is no
 * match and normal resolution runs instead — a tie stays honest
 * rather than guessing a print.
 */
const GOLD_STAR_STAGES = new Set(["ex", "gx", "v", "vmax", "vstar", "break", "mega"]);

export function findGoldStarAlias(
  cards: CatalogCard[],
  sets: Map<string, CatalogSet>,
  phrase: string,
): CardAlias | null {
  const normalized = normalize(phrase);
  if (!normalized) return null;
  let rest: string | null = null;
  if (normalized.startsWith("gold star ")) rest = normalized.slice("gold star ".length);
  else if (normalized.endsWith(" gold star")) rest = normalized.slice(0, -" gold star".length);
  else if (normalized.startsWith("goldstar ")) rest = normalized.slice("goldstar ".length);
  else if (normalized.endsWith(" goldstar")) rest = normalized.slice(0, -" goldstar".length);
  if (!rest) return null;
  const words = rest.split(" ").filter(Boolean);
  while (words.length > 1 && GOLD_STAR_STAGES.has(words[words.length - 1] ?? "")) words.pop();
  if (words.length === 0) return null;
  const want = [...words].sort().join(" ");
  const matches = cards.filter((card) => {
    if (!card.name.includes("★") && !(card.alias ?? "").includes("★")) return false;
    // The display name carries the ★ glyph ("Espeon ★"), which
    // normalize() expands to "gold star" — strip those two words back
    // out so the remainder is compared against the bare name only.
    const nameWords = normalize(card.alias ?? card.name)
      .split(" ")
      .filter((token) => token !== "gold" && token !== "star");
    return nameWords.length > 0 && [...nameWords].sort().join(" ") === want;
  });
  if (matches.length === 0) return null;
  // The nickname means the original print: earliest release wins.
  // Card-level dates override the set's (see types.ts); set dates are
  // "YYYY/MM/DD", card dates "YYYY-MM-DD", so compare hyphenated.
  const releasedOf = (card: CatalogCard): string =>
    (card.released ?? sets.get(card.set)?.released ?? "").replaceAll("/", "-");
  const ranked = [...matches].sort((a, b) => releasedOf(a).localeCompare(releasedOf(b)) || a.id.localeCompare(b.id));
  const best = ranked[0] as CatalogCard;
  if (ranked.length > 1 && releasedOf(ranked[1] as CatalogCard) === releasedOf(best)) return null;
  const baseName = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return {
    alias: `Gold Star ${baseName}`,
    aliasNormalized: normalized,
    cardId: best.id,
    source: "community",
    verified: true,
  };
}

/** Display nicknames for a card, e.g. ["Moonbreon"]. Empty when none. */
export function aliasesForCard(cardId: string, aliases: CardAlias[] = SEEDED_ALIASES): string[] {
  return aliases.filter((entry) => entry.cardId === cardId).map((entry) => entry.alias);
}
