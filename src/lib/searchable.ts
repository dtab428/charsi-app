import { catalogSearchTokens, toPublic, type IndexedCatalog } from "./catalog";
import { findAlias, findGoldStarAlias, SEEDED_ALIASES, type CardAlias } from "./card-aliases";
import { normalize, numbersEqual } from "./parse";
import { parseNaturalQuery, stripTrailingStages, type ParsedQuery } from "./query-parse";
import { preferredCardIdForQuery } from "./resolve";

/**
 * Desk search autocomplete (Dec 25, 2026, Dan on a voice call): as
 * the user types, the Desk shows catalog matches to tap instead of
 * finishing the whole query. Matches cover cards (by name AND by
 * community nickname — typing "moonbreon" suggests Umbreon VMAX)
 * and sealed products once the sealed catalog lands.
 *
 * Sealed is a seam, not a hard-code: the /api/suggest route loads
 * data/catalog/sealed.json when it exists and passes the items in;
 * with no file the list is cards only. The sealed catalog is being
 * built on its own branch — its items only need { id, name } plus
 * optional setName / number / image to appear here. When sealed
 * resolution lands in the resolver, tapping a sealed row will pull
 * it the same way a card does today.
 */

export type SealedSearchItem = {
  id: string;
  name: string;
  setName?: string | null;
  number?: string | null;
  image?: string | null;
};

export type SearchSuggestion = {
  kind: "card" | "sealed";
  id: string;
  name: string;
  setName: string;
  number: string;
  printedTotal: number;
  image: string | null;
  /** The nickname that matched, when the hit came from an alias. */
  aliasMatched?: string;
  score: number;
};

/** True when two strings are within one edit (insert, delete, substitute). */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function scoreTokens(
  displayNorm: string,
  tokens: Set<string>,
  setTokens: Set<string>,
  qTokens: string[],
  qNorm: string,
  /** The set-alias phrases of this card's set ("base set" → Base). */
  setAliasPhrases: ReadonlySet<string> = new Set(),
): number {
  if (displayNorm === qNorm) return 95;
  if (displayNorm.startsWith(qNorm)) return 85;
  // A query token matches a card token exactly, or as a prefix of one
  // (the user is still typing it — "gold star espe" must already rank
  // Espeon ★ above Alakazam ★, not tie alphabetically until the last
  // letter lands). Single letters are exact-only: a bare "e" matching
  // every token that starts with it is noise, not a signal.
  const tokenMatches = (token: string) => {
    if (tokens.has(token)) return true;
    if (token.length < 2) return false;
    for (const cardToken of tokens) if (cardToken.startsWith(token)) return true;
    // A one-letter misspelling still counts: "charzard" must match
    // "charizard" (Dec 25, Dan on his phone: the messy-sample line
    // "charzard base set 4" suggested nothing at all). Short tokens
    // stay exact/prefix-only — a one-edit match on two or three
    // letters is noise, not a signal.
    if (token.length < 4) return false;
    for (const cardToken of tokens) {
      if (cardToken.length < 4) continue;
      if (withinOneEdit(token, cardToken)) return true;
    }
    return false;
  };
  const matched = qTokens.filter(tokenMatches).length;
  if (matched === qTokens.length) return 75 + (displayNorm.includes(qNorm) ? 5 : 0);
  if (matched === 0) return 0;
  const leftover = qTokens.filter((token) => !tokenMatches(token));
  const setHits = leftover.filter((token) => setTokens.has(token)).length;
  // The leftover words spelling out the set's own alias phrase are a
  // stronger signal than the same words scattered across a longer set
  // name: "base set" IS Base (base1), while "Base Set 2" (base4) only
  // happens to contain both words — without this the wrong #4
  // Charizard outranked the Base Set one on the messy-sample line.
  const setAliasHit = leftover.length > 0 && setAliasPhrases.has(leftover.join(" "));
  return 40 + matched * 10 + setHits * 5 + (setAliasHit ? 10 : 0);
}

export function suggestItems(
  catalog: IndexedCatalog,
  query: string | ParsedQuery,
  aliases: CardAlias[] = SEEDED_ALIASES,
  sealed: SealedSearchItem[] = [],
  limit = 8,
): SearchSuggestion[] {
  const parsed = typeof query === "string" ? parseNaturalQuery(query) : query;
  const name = parsed.name.trim();
  if (!name) return [];
  const qTokens = stripTrailingStages(normalize(name).split(" ").filter(Boolean));
  if (qTokens.length === 0) return [];
  // A bare number in the query ("rayquaza 22") is the card number, not
  // a name word: no catalog token ever matches it, so it only drags the
  // score down. Pull it out and let an exact number match lift the card
  // instead — "Deoxys Rayquaza 22 reverse" should rank ex8-22 above the
  // Rayquaza & Deoxys LEGEND 89/90, which share the name words but not
  // the number.
  const numberToken = qTokens.find((token) => /^\d{1,3}$/.test(token) && Number(token) < 1990) ?? null;
  const matchTokens = numberToken ? qTokens.filter((token) => token !== numberToken) : qTokens;
  if (matchTokens.length === 0) return [];
  const qNorm = matchTokens.join(" ");

  const suggestions: SearchSuggestion[] = [];
  const seen = new Set<string>();

  const push = (suggestion: SearchSuggestion) => {
    if (seen.has(`${suggestion.kind}:${suggestion.id}`)) return;
    seen.add(`${suggestion.kind}:${suggestion.id}`);
    suggestions.push(suggestion);
  };

  // 1. Nickname first — the community name IS the card.
  const aliasHit = findAlias(aliases, qNorm);
  // "Gold Star <name>" is a nickname for the whole ★ class, not a
  // per-card entry — the general rule in card-aliases.ts. Same top
  // billing as a seeded nickname: the user typed the card's community
  // name in full, so it outranks every token-scored ★ card below.
  const nickname = aliasHit?.alias ?? findGoldStarAlias(catalog.cards, catalog.sets, qNorm);
  if (nickname) {
    const card = catalog.cards.find((candidate) => candidate.id === nickname.cardId);
    if (card) {
      const pub = toPublic(catalog, card);
      push({
        kind: "card",
        id: pub.id,
        name: pub.name,
        setName: pub.setName,
        number: pub.number,
        printedTotal: pub.printedTotal,
        image: pub.small || null,
        aliasMatched: nickname.alias,
        score: 100,
      });
    }
  }

  // 2. Cards whose search tokens cover the query (exact token or
  // prefix, so "char" finds Charizard while the user is still typing).
  const candidateIndices = new Set<number>();
  const hitTokens = new Set<string>();
  for (const token of matchTokens) {
    for (const [key, bucket] of catalog.tokenIndex) {
      if (key === token || key.startsWith(token)) {
        hitTokens.add(token);
        for (const index of bucket) candidateIndices.add(index);
      }
    }
  }
  // 3. Typo fallback: one edit off a dictionary word, same first
  // letter — per token, not just for a one-word query. A misspelling
  // inside a longer line ("charzard base set 4", Dec 25, Dan on his
  // phone) used to collect no candidates at all, because the old
  // fallback only ran when the whole query was a single token and no
  // other token had matched. Tokens that already hit stay as they are;
  // only the ones that missed get the one-edit expansion, so a typo
  // never floods the list with unrelated cards.
  for (const token of matchTokens) {
    if (hitTokens.has(token) || token.length < 4) continue;
    for (const word of catalog.dictionary.get(token[0] ?? "") ?? []) {
      if (!withinOneEdit(token, word)) continue;
      for (const index of catalog.tokenIndex.get(word) ?? []) candidateIndices.add(index);
    }
  }
  // Set-alias phrases per set ("base set" → base1), for the exact-phrase
  // bonus in scoreTokens below.
  const setAliasPhrases = new Map<string, Set<string>>();
  for (const alias of catalog.aliases) {
    const phrase = normalize(alias.phrase);
    if (!phrase) continue;
    for (const setId of alias.sets) {
      let phrases = setAliasPhrases.get(setId);
      if (!phrases) {
        phrases = new Set();
        setAliasPhrases.set(setId, phrases);
      }
      phrases.add(phrase);
    }
  }

  for (const index of candidateIndices) {
    const card = catalog.cards[index];
    if (!card) continue;
    const pub = toPublic(catalog, card);
    const set = catalog.sets.get(card.set);
    const setTokens = new Set(normalize(set?.alias ?? set?.name ?? "").split(" ").filter(Boolean));
    const score = scoreTokens(
      normalize(pub.name),
      new Set(catalogSearchTokens(card)),
      setTokens,
      matchTokens,
      qNorm,
      setAliasPhrases.get(card.set) ?? new Set(),
    );
    if (score <= 0) continue;
    push({
      kind: "card",
      id: pub.id,
      name: pub.name,
      setName: pub.setName,
      number: pub.number,
      printedTotal: pub.printedTotal,
      image: pub.small || null,
      // An exact number match lifts the card above same-name cards with
      // a different number (see the numberToken note above).
      score: score + (numberToken && numbersEqual(numberToken, pub.number) ? 25 : 0),
    });
  }

  // 4. Sealed products, ranked in the same list by the same token score.
  for (const item of sealed) {
    const displayNorm = normalize(item.name);
    const tokens = new Set([...displayNorm.split(" ").filter(Boolean), ...normalize(item.setName ?? "").split(" ").filter(Boolean)]);
    const score = scoreTokens(displayNorm, tokens, new Set<string>(), matchTokens, qNorm);
    if (score <= 0) continue;
    push({
      kind: "sealed",
      id: item.id,
      name: item.name,
      setName: item.setName ?? "",
      number: item.number ?? "",
      printedTotal: 0,
      image: item.image ?? null,
      score: score + (numberToken && numbersEqual(numberToken, item.number ?? "") ? 25 : 0),
    });
  }

  const ranked = suggestions.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  // A curated preference (see resolve.ts PREFERRED_CARD) settles a tie
  // the scorer can't: "Pikachu 025" names the 151 Pikachu, not the
  // McDonald's one it used to tie with at the top. The pick stays
  // available below — this only orders the list.
  const preferredId = preferredCardIdForQuery([...matchTokens, ...(numberToken ? [numberToken] : [])].join(" "));
  if (preferredId) {
    const at = ranked.findIndex((suggestion) => suggestion.kind === "card" && suggestion.id === preferredId);
    if (at > 0) {
      const [preferred] = ranked.splice(at, 1);
      if (preferred) ranked.unshift(preferred);
    }
  }
  return ranked.slice(0, limit);
}
