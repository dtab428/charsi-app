import type { IndexedCatalog } from "./catalog";
import { cardDisplayTokens, catalogSearchTokens, toPublic } from "./catalog";
import { findAlias, findGoldStarAlias, SEEDED_ALIASES, type CardAlias } from "./card-aliases";
import { normalize, numbersEqual, parseList, type LineFinish, type ParsedLine } from "./parse";
import type { CatalogCard, ResolveItem } from "./types";

const MAX_LINES = 80;
const RESERVED_CODES = new Set(["ex", "hp", "v"]);
const NOISE = new Set(["pokemon", "card", "cards", "the", "a", "of", "and"]);
const STAGES = new Set(["ex", "gx", "v", "vmax", "vstar", "break", "mega"]);

// A reverse holo is a parallel of a card that also exists without foil —
// it never exists for cards that are already a foil treatment of their
// own (Bulbapedia: a reverse holo is usually available for every card
// except Ultra Rare and Secret Rare cards and full-art cards). The
// catalog carries the marker in the card's subtypes (ex, GX, V, LEGEND,
// gold star, Prime...) or its rarity (Rare Ultra, Illustration Rare,
// Secret Rare...). LEGENDs are the case Dan hit: Pokemon.com's own
// HS—Undaunted checklist says cards 81–90 "come in one foil version",
// and the only non-holo print of a LEGEND is the World Championship
// deck version — a separate product, not a reverse holo. A card with
// none of these markers is assumed to have a reverse holo in its set.
const NO_REVERSE_SUBS = new Set(["ex", "gx", "v", "vmax", "vstar", "mega", "tag team", "break", "prime", "star", "prism star", "legend", "radiant", "v-union", "level-up", "ace spec", "eternamax"]);
const NO_REVERSE_RARITY = ["ultra rare", "rare ultra", "secret", "rainbow", "illustration rare", "hyper rare", "double rare", "shiny", "amazing rare", "radiant", "prism star", "shining", "ace spec", "mega hyper"];

function finishSupported(card: CatalogCard, finish: LineFinish | null): boolean {
  if (finish !== "reverse") return true;
  if (card.subs.some((sub) => NO_REVERSE_SUBS.has(sub.toLowerCase()))) return false;
  const rarity = card.rarity.toLowerCase();
  if (NO_REVERSE_RARITY.some((phrase) => rarity.includes(phrase))) return false;
  return true;
}

// Dan's stated preference (Dec 8 2026): when he says "corocoro mew" he
// means the 2001 Shining Mew (CoroCoro Comic May bonus card), not the
// 1997 glossy Mew. The 1997 Mew's display name is an exact match for the
// query, so the scorer would otherwise always pick it; this override
// encodes the preference explicitly instead of distorting display names.
// Keys are the query's tokens sorted, so word order doesn't matter
// ("mew corocoro" means the same as "corocoro mew").
const PREFERRED_CARD: Record<string, string> = {
  "corocoro mew": "ja-corocoro-shining-151",
  "151 corocoro mew": "ja-corocoro-shining-151",
  "corocoro mew shining": "ja-corocoro-shining-151",
  // Dan writes it two words ("coro coro mew", as on the desk) as often as
  // one — normalize() keeps the two words apart, so the one-word keys
  // above never matched it and the 1997 Mew won instead.
  "coro coro mew": "ja-corocoro-shining-151",
  "151 coro coro mew": "ja-corocoro-shining-151",
  "coro coro mew shining": "ja-corocoro-shining-151",
  // "Pikachu 025" is the 151 Pikachu (Dec 25, Dan's desk demo sample):
  // the sample's other 151 line is "Mew ex 151", and "025" is the
  // zero-padded form the 151 set's numbers are written in (025/165).
  // The scorer ties every Pikachu #25 — McDonald's 2021, 30th
  // Celebration, the Japanese 151 and web printings — and catalog
  // order used to crown the McDonald's one. There is no Base Set
  // Pikachu #25 (base1-25 is Dewgong; Base Set Pikachu is #58), so
  // nothing about the line points at Base. The padded and unpadded
  // forms name the same card; the other #25s stay offered as
  // alternatives — the preference only settles the pick.
  "025 pikachu": "sv3pt5-25",
  "25 pikachu": "sv3pt5-25",
};

/** The curated-preference lookup, shared with the suggest path so the
 * dropdown and the pull agree on the same card. Keys are the query's
 * tokens sorted, so word order doesn't matter. */
export function preferredCardIdForQuery(query: string): string | null {
  return PREFERRED_CARD[normalize(query).split(" ").sort().join(" ")] ?? null;
}

type Scored = { index: number; score: number; corrections: string[] };

function levenshtein(a: string, b: string, max: number): number {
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

function fuzzyWords(catalog: IndexedCatalog, token: string): string[] {
  if (token.length < 5 || catalog.tokenIndex.has(token)) return [];
  const max = token.length >= 8 ? 2 : 1;
  const hits: { word: string; distance: number }[] = [];
  for (const word of catalog.dictionary.get(token[0] ?? "") ?? []) {
    if (Math.abs(word.length - token.length) > max) continue;
    const distance = levenshtein(token, word, max);
    if (distance <= max) hits.push({ word, distance });
  }
  hits.sort((a, b) => a.distance - b.distance || a.word.localeCompare(b.word));
  return hits.slice(0, 12).map((hit) => hit.word);
}

function nearWeight(token: string, printed: string): number {
  if (printed.length < 5 || token.length < 5) return 0;
  const max = Math.max(printed.length, token.length) >= 8 ? 2 : 1;
  if (Math.abs(printed.length - token.length) > max) return 0;
  const distance = levenshtein(token, printed, max);
  // levenshtein returns max + 1 when the true distance exceeds the cap,
  // which is not a real distance — without this check a distance-5 pair
  // like "espeon"/"flareon" (max 1, capped return 2) earned 0.6 typo
  // credit and let every gold-star card crowd "gold star espeon".
  if (distance > max) return 0;
  if (distance === 0) return 1;
  if (distance === 1) return 0.86;
  if (distance === 2) return 0.6;
  return 0;
}

function cardTokens(card: CatalogCard): string[] {
  return catalogSearchTokens(card);
}

function hasStage(card: CatalogCard, tokens: string[], stage: string): boolean {
  if (tokens.includes(stage)) return true;
  return card.subs.some((sub) => sub.toLowerCase().replace(/[^a-z0-9]+/g, "") === stage);
}

function nameLeft(tokens: string[], consumed: Set<number>, number: string | null): string[] {
  return tokens.filter((token, index) => {
    if (consumed.has(index) || token === number) return false;
    if (NOISE.has(token) || STAGES.has(token)) return false;
    return true;
  });
}

function findSet(catalog: IndexedCatalog, tokens: string[], number: string | null) {
  let best: { setIds: string[]; consumed: Set<number>; words: number; names: number } | null = null;
  for (const alias of catalog.aliases) {
    if (alias.words.length > tokens.length) continue;
    const code = alias.words[0] ?? "";
    if (alias.words.length === 1 && RESERVED_CODES.has(code)) continue;
    for (let start = 0; start <= tokens.length - alias.words.length; start += 1) {
      let matches = true;
      for (let offset = 0; offset < alias.words.length; offset += 1) {
        if (tokens[start + offset] !== alias.words[offset]) {
          matches = false;
          break;
        }
      }
      if (!matches) continue;
      const consumed = new Set(alias.words.map((_, offset) => start + offset));
      const names = nameLeft(tokens, consumed, number);
      if (alias.words.length === 1 && /^\d+$/.test(code) && names.length === 0) continue;
      if (alias.words.length === 1 && names.length === 0 && catalog.tokenIndex.has(code)) continue;
      if (alias.words.length === 1 && names.length > 0 && catalog.tokenIndex.has(code)) {
        // The alias word is also a card-name word (e.g. "mew" is both the
        // 151 set's nickname and a card name). If the alias word together
        // with the remaining name words jointly names one card — their
        // token buckets intersect — the word is part of the card name,
        // not a set reference, so don't consume it. "shining mew" names
        // the Shining Mew card; "charizard jungle" doesn't name a card
        // (no card carries both tokens), so "jungle" still reads as the
        // Jungle set there.
        const words = [code, ...names];
        if (words.every((word) => catalog.tokenIndex.has(word))) {
          const buckets = words.map((word) => catalog.tokenIndex.get(word) ?? []);
          const smallest = buckets.reduce((a, b) => (a.length <= b.length ? a : b));
          const joint = smallest.some((index) => buckets.every((bucket) => bucket === smallest || bucket.includes(index)));
          if (joint) {
            // A number overrules the joint-name guard: "rayquaza deoxys
            // 22" names the Deoxys set's #22 even though "rayquaza" +
            // "deoxys" also jointly name the Rayquaza & Deoxys Legend
            // cards, which carry neither that number nor the remaining
            // name. Only let the guard stand when the number doesn't pick
            // a card in this set whose name covers the remaining words.
            const numbered =
              number != null
                ? alias.sets.flatMap((setId) => catalog.setIndex.get(setId) ?? []).filter((index) => numbersEqual(number, catalog.cards[index]?.num ?? ""))
                : [];
            const covers = numbered.some((index) => names.every((token) => tokenWeight(catalog.cards[index] as CatalogCard, token) >= 0.86));
            if (!covers) continue;
          }
        }
      }
      const hit = { setIds: alias.sets, consumed, words: alias.words.length, names: names.length };
      if (!best || hit.words > best.words || (hit.words === best.words && hit.names > best.names)) best = hit;
    }
  }
  return { setIds: best?.setIds ?? [], consumed: best?.consumed ?? new Set<number>() };
}

function fuzzySetWord(catalog: IndexedCatalog, token: string): { word: string; sets: string[] } | null {
  if (token.length < 5 || /\d/.test(token) || catalog.tokenIndex.has(token)) return null;
  const max = 1;
  let best: { distance: number; word: string; sets: string[] } | null = null;
  let runner = max + 1;
  for (const alias of catalog.aliases) {
    if (alias.words.length !== 1) continue;
    const word = alias.words[0] ?? "";
    if (!word || word[0] !== token[0] || Math.abs(word.length - token.length) > max) continue;
    const distance = levenshtein(token, word, max);
    if (distance === 0 || distance > max) continue;
    if (!best || distance < best.distance) {
      runner = best ? best.distance : runner;
      best = { distance, word, sets: alias.sets };
    } else if (distance < runner) runner = distance;
  }
  if (!best || best.distance === runner) return null;
  return { word: best.word, sets: best.sets };
}

function nameTokensOf(line: ParsedLine, consumed: Set<number>): string[] {
  return line.tokens.filter((token, index) => {
    if (consumed.has(index)) return false;
    if (line.number && token === line.number) return false;
    if (NOISE.has(token)) return false;
    return true;
  });
}

function tokenWeight(card: CatalogCard, token: string): number {
  const tokens = cardTokens(card);
  if (tokens.includes(token)) return 1;
  return Math.max(0, ...tokens.map((printed) => nearWeight(token, printed)));
}

// A query word that is also a set's name (e.g. "deoxys" → the EX Deoxys
// set) is a set hint when the remaining words name a card in that set.
// findSet() won't consume the word in that case: the joint-name guard
// keeps it as a card-name word because "rayquaza deoxys" jointly names
// the Rayquaza & Deoxys LEGEND cards. The hint keeps the word as a name
// token for cards outside the set (the LEGEND still matches it by name)
// but lets the set's own cards rank on it — a candidate whose set
// matches a query word ranks above one whose name merely contains it.
function setHint(catalog: IndexedCatalog, tokens: string[], consumed: Set<number>, number: string | null): { setIds: string[]; words: string[] } {
  let best: { setIds: string[]; words: string[] } | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    if (consumed.has(index)) continue;
    const token = tokens[index] ?? "";
    if (token.length < 3 || RESERVED_CODES.has(token) || NOISE.has(token)) continue;
    const alias = catalog.aliases.find((entry) => entry.words.length === 1 && entry.words[0] === token);
    if (!alias) continue;
    // The other words must point at the set: some card in the hinted set
    // has to cover them. Stages are scored separately, so they don't
    // count here — "rayquaza deoxys ex" still hints EX Deoxys.
    const rest = tokens.filter((word, other) => other !== index && !consumed.has(other) && !NOISE.has(word) && !STAGES.has(word) && word !== number);
    if (rest.length === 0) continue;
    const covers = alias.sets.some((setId) =>
      (catalog.setIndex.get(setId) ?? []).some((cardIndex) => {
        const card = catalog.cards[cardIndex] as CatalogCard;
        return rest.every((word) => tokenWeight(card, word) >= 0.86);
      }),
    );
    if (!covers) continue;
    const hit = { setIds: alias.sets, words: [token] };
    if (!best || hit.setIds.length < best.setIds.length) best = hit;
  }
  return best ?? { setIds: [], words: [] };
}

function scoreCard(card: CatalogCard, nameTokens: string[], setIds: string[], number: string | null, modifiers: string[], finish: LineFinish | null, setHintIds: string[] = [], hintWords: string[] = []): number {
  const tokens = cardTokens(card);
  const inHintedSet = setHintIds.length > 0 && setHintIds.includes(card.set);
  // Inside the hinted set the hint word is the set, not the name — score
  // the card on the remaining words. "rayquaza" alone names Rayquaza #22
  // exactly; scoring it on "rayquaza deoxys" would punish it for not
  // being the LEGEND, whose name contains both words.
  const effectiveTokens = inHintedSet ? nameTokens.filter((token) => !hintWords.includes(token)) : nameTokens;
  let nameScore = 0.42;
  if (effectiveTokens.length > 0) {
    let hit = 0;
    for (const token of effectiveTokens) {
      if (tokens.includes(token)) {
        hit += 1;
        continue;
      }
      const best = Math.max(0, ...tokens.map((printed) => nearWeight(token, printed)));
      hit += best;
    }
    const recall = hit / effectiveTokens.length;
    // Similarity is judged against the display name only — search tokens
    // (romaji, species fallbacks) earn recall but must not drag the ratio
    // or the extra-token penalty down. Word order is not a signal — the
    // user types the name words in any order — so both sides are sorted
    // before comparing: without this, the ★ expansion put "gold star"
    // in every gold star's display name and the raw string distance let
    // the wrong gold star crowd the right one ("gold star flareon"
    // scored nearer "espeon gold star" than "flareon gold star").
    const display = cardDisplayTokens(card);
    const printed = [...display].sort().join(" ");
    const joined = [...effectiveTokens].sort().join(" ");
    const distance = levenshtein(joined, printed, 12);
    const ratio = 1 - distance / Math.max(joined.length, printed.length, 1);
    const exact = joined === printed ? 0.12 : 0;
    const extra = Math.max(0, display.length - effectiveTokens.length) * 0.035;
    nameScore = 0.64 * recall + 0.36 * Math.max(0, ratio) + exact - extra;
  }

  let score = nameScore * 0.62;
  if (setIds.length > 0) score += setIds.includes(card.set) ? 0.23 : -0.3;
  if (inHintedSet) score += 0.15;
  if (number) score += numbersEqual(number, card.num) ? 0.32 : -0.38;
  // The finish only breaks near-ties between printings of the same card:
  // "dragonite expedition holo" names #9 (Rare Holo) and #43 (Rare)
  // identically on name and set, so without it the two tie and the call
  // stays ambiguous. The bonus is small on purpose — it never overrules
  // name, set, or number evidence. Only "holo" is scored: no card in
  // the catalog carries "reverse" in its rarity, so a reverse branch
  // could only ever penalise every candidate equally and push good
  // matches (like a stamped TRR ask) below the 0.72 bar. Reverse-holo
  // printings are separated by the desk's variant/stamp logic instead.
  if (finish === "holo") score += /holo/i.test(card.rarity) && !/reverse/i.test(card.rarity) ? 0.06 : -0.06;

  for (const stage of effectiveTokens) {
    if (!STAGES.has(stage)) continue;
    score += hasStage(card, tokens, stage) ? 0.05 : -0.07;
  }
  if (modifiers.includes("promo") && /promo/i.test(card.rarity)) score += 0.05;
  return score;
}

function collect(catalog: IndexedCatalog, nameTokens: string[], setIds: string[], number: string | null): number[] {
  const indexes = new Set<number>();
  const expanded = nameTokens.flatMap((token) => [token, ...fuzzyWords(catalog, token)]);
  for (const token of expanded) {
    const bucket = catalog.tokenIndex.get(token);
    if (!bucket || bucket.length > 1800) continue;
    for (const index of bucket) indexes.add(index);
  }
  if (setIds.length > 0 && number) {
    for (const setId of setIds) {
      for (const index of catalog.setIndex.get(setId) ?? []) {
        const card = catalog.cards[index];
        if (card && numbersEqual(number, card.num)) indexes.add(index);
      }
    }
  }
  if (indexes.size === 0 && setIds.length > 0) {
    for (const setId of setIds) {
      for (const index of catalog.setIndex.get(setId) ?? []) indexes.add(index);
    }
  }
  return [...indexes].slice(0, 900);
}

function correctionsFor(card: CatalogCard, nameTokens: string[]): string[] {
  const tokens = cardTokens(card);
  const corrections: string[] = [];
  for (const token of nameTokens) {
    if (tokens.includes(token) || token.length < 5) continue;
    const near = tokens.find((printed) => {
      const max = Math.max(printed.length, token.length) >= 8 ? 2 : 1;
      return printed.length >= 5 && Math.abs(printed.length - token.length) <= max && levenshtein(token, printed, max) <= max;
    });
    if (near) corrections.push(`${token} → ${near}`);
  }
  return corrections;
}

function notesFor(line: ParsedLine): string[] {
  const notes: string[] = [];
  if (line.stampRead) {
    notes.push("“Stamp” is read as the reverse holo, the printing that carries the set stamp. Pick another printing below if you meant something else.");
  }
  if (line.modifiers.includes("shadowless")) {
    notes.push("Shadowless isn’t its own row. Check the border.");
  }
  return notes;
}

// Promo numbers carry 1–2 digits ("dp47", "sl7", "bw47"), so the parser's
// trailing-number rule (3–4 digits) never claims them. Promote the last
// token to the number when it looks like a prefixed number, was not
// consumed as a set alias, and is a real card number in the catalog — the
// catalog check keeps set codes ("dp1") and typos from being read as
// numbers.
const PROMO_NUMBER = /^[a-z]{1,4}\d{1,4}$/;
const catalogNumbers = new WeakMap<IndexedCatalog, Set<string>>();
function isCatalogNumber(catalog: IndexedCatalog, token: string): boolean {
  let numbers = catalogNumbers.get(catalog);
  if (!numbers) {
    numbers = new Set(catalog.cards.map((card) => card.num.toLowerCase()));
    catalogNumbers.set(catalog, numbers);
  }
  return numbers.has(token.toLowerCase());
}

const cardByIdCache = new WeakMap<IndexedCatalog, Map<string, CatalogCard>>();
function cardById(catalog: IndexedCatalog, id: string): CatalogCard | null {
  let map = cardByIdCache.get(catalog);
  if (!map) {
    map = new Map(catalog.cards.map((card) => [card.id, card]));
    cardByIdCache.set(catalog, map);
  }
  return map.get(id) ?? null;
}

/**
 * Community-nickname match for one parsed line. The nickname is the
 * whole name part: grading ("psa 10"), finish words ("reverse holo")
 * and an explicit number are already pulled out of line.tokens by
 * parseList, and a trailing stage word ("vmax") is stripped here, so
 * "moonbreon psa 10", "bubble mew 232" and "rainbow charizard vmax"
 * all hit. A number that names a different print overrules the
 * nickname — "moonbreon 214" is the rainbow Umbreon VMAX, not the
 * Moonbreon — so the line falls through to normal resolution.
 * Runs BEFORE findSet: a set alias could otherwise eat a nickname
 * word ("mew" is the 151 set alias) and hide the match. "Gold Star
 * <name>" takes the same path via the general ★ rule in
 * card-aliases.ts — it is a nickname for the whole class, not a
 * per-card entry.
 */
function aliasForLine(
  catalog: IndexedCatalog,
  line: ParsedLine,
  aliases: CardAlias[],
): { card: CatalogCard; alias: CardAlias; fuzzy: boolean; correction?: string; note?: string } | null {
  const nameTokens = line.tokens.filter((token) => token !== line.number);
  const tokens = [...nameTokens];
  while (tokens.length > 1 && STAGES.has(tokens[tokens.length - 1] ?? "")) tokens.pop();
  const phrase = tokens.join(" ");
  if (!phrase) return null;
  const hit = findAlias(aliases, phrase);
  if (hit) {
    const card = cardById(catalog, hit.alias.cardId);
    if (!card) return null;
    if (line.number && !numbersEqual(line.number, card.num)) return null;
    return { card, alias: hit.alias, fuzzy: hit.fuzzy, correction: hit.correction };
  }
  // "Gold Star <name>" is a nickname for the whole ★ class — the
  // general rule in card-aliases.ts, not a per-card entry. Same
  // treatment as a seeded nickname: the community name IS the card.
  const goldStar = findGoldStarAlias(catalog.cards, catalog.sets, phrase);
  if (goldStar) {
    const card = cardById(catalog, goldStar.cardId);
    if (!card) return null;
    if (line.number && !numbersEqual(line.number, card.num)) return null;
    return {
      card,
      alias: goldStar,
      fuzzy: false,
      note: "Gold Star is the community nickname for ★ cards — the star in this card's name.",
    };
  }
  return null;
}

function resolveLine(catalog: IndexedCatalog, line: ParsedLine, aliases: CardAlias[] = SEEDED_ALIASES): ResolveItem {
  const aliasHit = aliasForLine(catalog, line, aliases);
  if (aliasHit) {
    return {
      raw: line.raw,
      quantity: line.quantity,
      modifiers: line.modifiers,
      grading: line.grading,
      finish: line.finish,
      stampRead: line.stampRead,
      condition: line.condition,
      rawCondition: line.rawCondition,
      status: "matched",
      confidence: aliasHit.fuzzy ? 0.9 : 1,
      notes: [
        ...notesFor(line),
        aliasHit.note ?? `Also known as “${aliasHit.alias.alias}” — a community nickname for this card.`,
      ],
      corrections: aliasHit.correction ? [aliasHit.correction] : [],
      card: toPublic(catalog, aliasHit.card),
      alternatives: [],
    };
  }
  let located = findSet(catalog, line.tokens, line.number);
  const setCorrections: string[] = [];
  if (located.setIds.length === 0) {
    for (let index = 0; index < line.tokens.length; index += 1) {
      const token = line.tokens[index] ?? "";
      if (line.number && token === line.number) continue;
      const hit = fuzzySetWord(catalog, token);
      if (!hit) continue;
      located = { setIds: hit.sets, consumed: new Set([index]) };
      setCorrections.push(`${token} → ${hit.word}`);
      break;
    }
  }
  let number = line.number;
  if (!number) {
    const lastIndex = line.tokens.length - 1;
    const last = line.tokens[lastIndex] ?? "";
    if (lastIndex >= 0 && !located.consumed.has(lastIndex) && PROMO_NUMBER.test(last) && isCatalogNumber(catalog, last)) {
      number = last;
    }
  }
  const effective = number ? { ...line, number } : line;
  const hint = setHint(catalog, line.tokens, located.consumed, number);
  const nameTokens = nameTokensOf(effective, located.consumed);
  const base = {
    raw: line.raw,
    quantity: line.quantity,
    modifiers: line.modifiers,
    grading: line.grading,
    finish: line.finish,
    stampRead: line.stampRead,
    condition: line.condition,
    rawCondition: line.rawCondition,
    notes: notesFor(line),
    corrections: [] as string[],
  };

  if (nameTokens.length === 0 && (located.setIds.length === 0 || !number)) {
    return { ...base, status: "unmatched", confidence: 0, card: null, alternatives: [] };
  }

  const ranked: Scored[] = collect(catalog, nameTokens, located.setIds, number)
    .map((index) => ({
      index,
      score: scoreCard(catalog.cards[index] as CatalogCard, nameTokens, located.setIds, number, line.modifiers, line.finish, hint.setIds, hint.words),
      corrections: [],
    }))
    .sort((a, b) => b.score - a.score);

  let best = ranked[0];
  let second = ranked[1];
  if (!best || best.score < 0.4) {
    const alternatives = ranked
      .filter((entry) => entry.score >= 0.34)
      .slice(0, 4)
      .map((entry) => toPublic(catalog, catalog.cards[entry.index] as CatalogCard));
    return { ...base, status: "unmatched", confidence: best?.score ?? 0, card: null, alternatives };
  }

  // A curated preference (see PREFERRED_CARD) promotes one card to the
  // winner when it genuinely matches the query. It runs after the 0.4
  // floor above, so the floor judges the natural best, not the promoted
  // card. The gate is token coverage, not score: the string-similarity
  // ratio punishes word order ("mew corocoro" vs "shining mew" scores
  // 0.397), while the card still carries every query token. The promoted
  // card keeps its own score; only its position and the
  // matched/ambiguous call change.
  let preferred = false;
  const preferredId = preferredCardIdForQuery(line.raw);
  if (preferredId) {
    const preferredPos = ranked.findIndex((entry) => catalog.cards[entry.index]?.id === preferredId);
    const preferredCard = preferredPos >= 0 ? (catalog.cards[ranked[preferredPos]?.index as number] as CatalogCard) : null;
    const coversQuery =
      preferredCard !== null && nameTokens.every((token) => tokenWeight(preferredCard, token) >= 0.86);
    if (preferredPos === 0) {
      // Already the winner; the preference still settles the call below.
      preferred = true;
    } else if (preferredPos > 0 && coversQuery) {
      const [entry] = ranked.splice(preferredPos, 1);
      if (entry) {
        ranked.unshift(entry);
        preferred = true;
      }
    }
    best = ranked[0] as Scored;
    second = ranked[1];
  }

  // A finish that cannot exist on a card is a mismatch signal, not a
  // printing question (see finishSupported above). Stable partition:
  // every candidate that can carry the finish ranks above every
  // candidate that can't, keeping score order inside each group. A tie
  // between a reverse-capable card and a gold star or an ex breaks toward
  // the card the finish can describe ("rayquaza deoxys reverse":
  // Rayquaza #22 over Rayquaza ★ #107 and Rayquaza ex #102, all in EX
  // Deoxys). When nothing can carry the finish, the order doesn't
  // change. Demoted cards keep their score and can still show as
  // alternatives.
  if (line.finish === "reverse") {
    const supports = (entry: Scored) => finishSupported(catalog.cards[entry.index] as CatalogCard, line.finish);
    ranked.sort((a, b) => Number(!supports(a)) - Number(!supports(b)));
    best = ranked[0] as Scored;
    second = ranked[1];
  }

  const winner = catalog.cards[best.index] as CatalogCard;
  const sameSlot = ranked.filter((entry) => {
    const card = catalog.cards[entry.index] as CatalogCard;
    return Boolean(number) && located.setIds.includes(card.set) && numbersEqual(number as string, card.num);
  });
  const lead = second ? best.score - second.score : 1;
  const locked = sameSlot.length === 1 && best.score >= 0.5;
  // An exact display-name match with a clear lead is a confident
  // identification even without a set or number: a bare exact name
  // otherwise caps at 0.694 (1.12 * 0.62) and could never reach the 0.72
  // bar. Printings that share the name tie each other, so the lead check
  // keeps genuinely ambiguous names ("Shining Mew" with its English and
  // Japanese printings) asking for a pick.
  const display = cardDisplayTokens(winner);
  const exactName =
    (display.length > 0 && display.length === nameTokens.length && nameTokens.every((token) => display.includes(token))) ||
    // A gold-star card's display name is "Espeon ★", so "gold star espeon"
    // never matches it token-for-token — but it does match the card's
    // search tokens exactly, and the display name sits inside the query,
    // so the user did type this card's name in full.
    (cardTokens(winner).length === nameTokens.length &&
      nameTokens.every((token) => cardTokens(winner).includes(token)) &&
      display.every((token) => nameTokens.includes(token)));
  const status = preferred || locked || (exactName && lead >= 0.075) || (best.score >= 0.72 && lead >= 0.075) ? "matched" : "ambiguous";
  const closeTokens = nameTokens.filter((token) =>
    ranked.some((entry) => {
      const weight = tokenWeight(catalog.cards[entry.index] as CatalogCard, token);
      return weight >= 0.86 && weight < 1;
    }),
  );
  const alternatives = ranked
    .slice(1)
    .filter((entry) => entry.score >= 0.4 && best.score - entry.score <= 0.28)
    .filter((entry) => closeTokens.every((token) => tokenWeight(catalog.cards[entry.index] as CatalogCard, token) >= 0.86))
    .slice(0, 4)
    .map((entry) => toPublic(catalog, catalog.cards[entry.index] as CatalogCard));

  return {
    ...base,
    status,
    confidence: Math.max(0, Math.min(1, best.score)),
    corrections: [...setCorrections, ...correctionsFor(winner, nameTokens)],
    card: toPublic(catalog, winner),
    alternatives,
  };
}

const BULK = /^(?:please\s+)?(?:include|add|show|list|pull)\s+(?:me\s+)?(?:all|every)\b|^(?:all|every)\s+(?:the\s+|of\s+)?/;

function numberRank(num: string): number {
  const match = /(\d+)/.exec(num);
  return match ? Number(match[1]) : 9999;
}

function expandBulk(catalog: IndexedCatalog, line: ParsedLine): ResolveItem[] | null {
  const text = normalize(line.raw);
  if (!BULK.test(text)) return null;
  const stripped = text
    .replace(/^(?:please\s+)?(?:include|add|show|list|pull)\s+(?:me\s+)?/, "")
    .replace(/^(?:all|every)\s+(?:the\s+|of\s+)?/, "")
    .replace(/\b(?:cards?|printings?|stamps?|from|for|in|of|the|set)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const inner = parseList(stripped)[0];
  const blank = {
    raw: line.raw,
    quantity: 1,
    modifiers: line.modifiers,
    grading: line.grading,
    finish: line.finish,
    stampRead: line.stampRead,
    condition: line.condition,
    rawCondition: line.rawCondition,
    corrections: [] as string[],
  };
  if (!inner) {
    return [{ ...blank, status: "unmatched", confidence: 0, card: null, alternatives: [], notes: ["Name a card or a set after “include all”."] }];
  }
  const located = findSet(catalog, inner.tokens, inner.number);
  const stampRead = inner.stampRead || /\bstamps?\b/.test(text);
  const finish = stampRead && !inner.finish ? "reverse" : inner.finish;
  let names = nameTokensOf(inner, located.consumed).filter((token) => !["stamp", "stamps", "stamped", "holo", "holos", "holofoil"].includes(token));
  if (located.setIds.length > 0) names = names.filter((token) => token !== "ex");
  const holoOnly = finish === "holo";
  const pool = catalog.cards.filter((card) => {
    if (located.setIds.length > 0 && !located.setIds.includes(card.set)) return false;
    if (names.length > 0 && !names.every((token) => cardTokens(card).includes(token))) return false;
    if (located.setIds.length === 0 && names.length === 0) return false;
    if (holoOnly && (!/holo/i.test(card.rarity) || /reverse/i.test(card.rarity))) return false;
    return true;
  });
  pool.sort((a, b) => numberRank(a.num) - numberRank(b.num) || a.name.localeCompare(b.name));
  if (pool.length === 0) {
    return [{ ...blank, modifiers: inner.modifiers, finish, stampRead, status: "unmatched", confidence: 0, card: null, alternatives: [], notes: ["That request didn’t match a set or a card name."] }];
  }
  const kept = pool.slice(0, MAX_LINES);
  const label = holoOnly ? "holo cards" : stampRead || finish === "reverse" ? "reverse-holo printings" : "cards";
  return kept.map((card, index) => ({
    ...blank,
    modifiers: inner.modifiers,
    finish,
    stampRead,
    status: "matched" as const,
    confidence: 1,
    notes: [
      `Included because you asked for every ${label}.`,
      ...(pool.length > kept.length && index === kept.length - 1 ? [`Showing ${kept.length} of ${pool.length}. The list stops at ${MAX_LINES}.`] : []),
    ],
    card: toPublic(catalog, card),
    alternatives: [],
  }));
}

export function resolveText(
  catalog: IndexedCatalog,
  text: string,
  aliases: CardAlias[] = SEEDED_ALIASES,
  locked: Record<number, LockedPick> = {},
): ResolveItem[] {
  const lines = parseList(text);
  if (lines.length > MAX_LINES) {
    throw new RangeError(`Keep a pull to ${MAX_LINES} cards.`);
  }
  const items: ResolveItem[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] as ParsedLine;
    // A user's explicit picker selection is FINAL (Dec 25, Dan on his
    // phone: he picked Gold Star Espeon and "Pull the cards" replaced
    // it with Espeon #16 Sandstorm). A locked line is never re-resolved
    // to a different card: the picked card is the item, with the
    // finish the line asks for, or the pick's finish when the line
    // carries none. A lock only applies when the item it produces
    // lands on the same slot the Desk recorded the pick for — an
    // earlier bulk line shifts every later item by one, and a
    // mis-slotted lock would pin the wrong line to a card. When
    // shifted, or when the locked card isn't in the catalog, the line
    // resolves normally instead — a stale lock never breaks a pull.
    const lock = locked[lineIndex];
    if (lock && items.length === lineIndex) {
      const card = cardById(catalog, lock.cardId);
      if (card) {
        const finish = line.finish ?? lock.finish ?? null;
        items.push({
          raw: line.raw,
          quantity: line.quantity,
          modifiers: line.modifiers,
          grading: line.grading,
          finish,
          stampRead: line.stampRead,
          condition: line.condition,
          rawCondition: line.rawCondition,
          status: finish ? "matched" : "ambiguous",
          confidence: 1,
          notes: [...notesFor(line), "Picked from the list — the pull keeps your pick."],
          corrections: [],
          card: toPublic(catalog, card),
          alternatives: [],
        });
        continue;
      }
    }
    const bulk = expandBulk(catalog, line);
    if (bulk) {
      const room = MAX_LINES - items.length;
      if (room <= 0) break;
      const slice = bulk.slice(0, room);
      if (bulk.length > room) {
        const last = slice[slice.length - 1];
        if (last) last.notes = [...last.notes, `Showing ${items.length + slice.length} cards. The list stops at ${MAX_LINES}.`];
      }
      items.push(...slice);
      continue;
    }
    items.push(resolveLine(catalog, line, aliases));
  }
  return items;
}

/**
 * A dropdown pick the Desk hands to the pull so the line keeps the
 * card the user chose: the catalog id, plus the finish the pick
 * carried (null when the pick was bare — the Board then asks for the
 * printing after the pull, exactly like a finish-less pick).
 */
export type LockedPick = {
  cardId: string;
  finish?: LineFinish | null;
};
