import type { IndexedCatalog } from "./catalog";
import { cardDisplayTokens, catalogSearchTokens, toPublic } from "./catalog";
import { normalize, numbersEqual, parseList, type LineFinish, type ParsedLine } from "./parse";
import type { CatalogCard, ResolveItem } from "./types";

const MAX_LINES = 80;
const RESERVED_CODES = new Set(["ex", "hp", "v"]);
const NOISE = new Set(["pokemon", "card", "cards", "the", "a", "of", "and"]);
const STAGES = new Set(["ex", "gx", "v", "vmax", "vstar", "break", "mega"]);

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
};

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

function scoreCard(card: CatalogCard, nameTokens: string[], setIds: string[], number: string | null, modifiers: string[], finish: LineFinish | null): number {
  const tokens = cardTokens(card);
  let nameScore = 0.42;
  if (nameTokens.length > 0) {
    let hit = 0;
    for (const token of nameTokens) {
      if (tokens.includes(token)) {
        hit += 1;
        continue;
      }
      const best = Math.max(0, ...tokens.map((printed) => nearWeight(token, printed)));
      hit += best;
    }
    const recall = hit / nameTokens.length;
    const joined = nameTokens.join(" ");
    // Similarity is judged against the display name only — search tokens
    // (romaji, species fallbacks) earn recall but must not drag the ratio
    // or the extra-token penalty down.
    const display = cardDisplayTokens(card);
    const printed = display.join(" ");
    const distance = levenshtein(joined, printed, 12);
    const ratio = 1 - distance / Math.max(joined.length, printed.length, 1);
    const exact = joined === printed ? 0.12 : 0;
    const extra = Math.max(0, display.length - nameTokens.length) * 0.035;
    nameScore = 0.64 * recall + 0.36 * Math.max(0, ratio) + exact - extra;
  }

  let score = nameScore * 0.62;
  if (setIds.length > 0) score += setIds.includes(card.set) ? 0.23 : -0.3;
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

  for (const stage of nameTokens) {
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

function resolveLine(catalog: IndexedCatalog, line: ParsedLine): ResolveItem {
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
  const nameTokens = nameTokensOf(effective, located.consumed);
  const base = {
    raw: line.raw,
    quantity: line.quantity,
    modifiers: line.modifiers,
    grading: line.grading,
    finish: line.finish,
    stampRead: line.stampRead,
    notes: notesFor(line),
    corrections: [] as string[],
  };

  if (nameTokens.length === 0 && (located.setIds.length === 0 || !number)) {
    return { ...base, status: "unmatched", confidence: 0, card: null, alternatives: [] };
  }

  const ranked: Scored[] = collect(catalog, nameTokens, located.setIds, number)
    .map((index) => ({
      index,
      score: scoreCard(catalog.cards[index] as CatalogCard, nameTokens, located.setIds, number, line.modifiers, line.finish),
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
  const preferredId = PREFERRED_CARD[normalize(line.raw).split(" ").sort().join(" ")];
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
  // keeps genuinely ambiguous names ("Pikachu 025", "Shining Mew" with
  // its English and Japanese printings) asking for a pick.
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

export function resolveText(catalog: IndexedCatalog, text: string): ResolveItem[] {
  const lines = parseList(text);
  if (lines.length > MAX_LINES) {
    throw new RangeError(`Keep a pull to ${MAX_LINES} cards.`);
  }
  const items: ResolveItem[] = [];
  for (const line of lines) {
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
    items.push(resolveLine(catalog, line));
  }
  return items;
}
