import { catalogSearchTokens, toPublic, type IndexedCatalog } from "./catalog";
import { findAlias, SEEDED_ALIASES, type CardAlias } from "./card-aliases";
import { normalize } from "./parse";
import { parseNaturalQuery, stripTrailingStages, type ParsedQuery } from "./query-parse";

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
): number {
  if (displayNorm === qNorm) return 95;
  if (displayNorm.startsWith(qNorm)) return 85;
  const matched = qTokens.filter((token) => tokens.has(token)).length;
  if (matched === qTokens.length) return 75 + (displayNorm.includes(qNorm) ? 5 : 0);
  if (matched === 0) return 0;
  const leftover = qTokens.filter((token) => !tokens.has(token));
  const setHits = leftover.filter((token) => setTokens.has(token)).length;
  return 40 + matched * 10 + setHits * 5;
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
  const qNorm = qTokens.join(" ");

  const suggestions: SearchSuggestion[] = [];
  const seen = new Set<string>();

  const push = (suggestion: SearchSuggestion) => {
    if (seen.has(`${suggestion.kind}:${suggestion.id}`)) return;
    seen.add(`${suggestion.kind}:${suggestion.id}`);
    suggestions.push(suggestion);
  };

  // 1. Nickname first — the community name IS the card.
  const aliasHit = findAlias(aliases, qNorm);
  if (aliasHit) {
    const card = catalog.cards.find((candidate) => candidate.id === aliasHit.alias.cardId);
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
        aliasMatched: aliasHit.alias.alias,
        score: 100,
      });
    }
  }

  // 2. Cards whose search tokens cover the query (exact token or
  // prefix, so "char" finds Charizard while the user is still typing).
  const candidateIndices = new Set<number>();
  for (const token of qTokens) {
    for (const [key, bucket] of catalog.tokenIndex) {
      if (key === token || key.startsWith(token)) {
        for (const index of bucket) candidateIndices.add(index);
      }
    }
  }
  // 3. Typo fallback: one edit off a dictionary word, same first letter.
  if (candidateIndices.size === 0 && qTokens.length === 1) {
    const token = qTokens[0] ?? "";
    for (const word of catalog.dictionary.get(token[0] ?? "") ?? []) {
      if (!withinOneEdit(token, word)) continue;
      for (const index of catalog.tokenIndex.get(word) ?? []) candidateIndices.add(index);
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
      qTokens,
      qNorm,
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
      score,
    });
  }

  // 4. Sealed products, ranked in the same list by the same token score.
  for (const item of sealed) {
    const displayNorm = normalize(item.name);
    const tokens = new Set([...displayNorm.split(" ").filter(Boolean), ...normalize(item.setName ?? "").split(" ").filter(Boolean)]);
    const score = scoreTokens(displayNorm, tokens, new Set<string>(), qTokens, qNorm);
    if (score <= 0) continue;
    push({
      kind: "sealed",
      id: item.id,
      name: item.name,
      setName: item.setName ?? "",
      number: item.number ?? "",
      printedTotal: 0,
      image: item.image ?? null,
      score,
    });
  }

  return suggestions.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit);
}
