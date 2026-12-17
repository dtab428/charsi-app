import fs from "node:fs";
import path from "node:path";
import type { CatalogCard, CatalogSet, PublicCard } from "./types";
import { limitlessJaImageUrl } from "./ja-images";
import { normalize } from "./parse";

type Alias = { phrase: string; words: string[]; sets: string[] };

export type IndexedCatalog = {
  cards: CatalogCard[];
  sets: Map<string, CatalogSet>;
  aliases: Alias[];
  tokenIndex: Map<string, number[]>;
  dictionary: Map<string, string[]>;
  setIndex: Map<string, number[]>;
};

type CatalogFile = {
  sets: CatalogSet[];
  aliases: { phrase: string; sets: string[] }[];
  cards: CatalogCard[];
};

// Collectors say “Expedition,” while the catalog name is “Expedition Base Set.”
const NICKNAMES: { phrase: string; sets: string[] }[] = [
  { phrase: "expedition", sets: ["ecard1"] },
  { phrase: "expedition base", sets: ["ecard1"] },
];

function withNicknames(aliases: Alias[]): Alias[] {
  const seen = new Set(aliases.map((alias) => alias.phrase));
  const extra = NICKNAMES.flatMap((nickname) => {
    const phrase = normalize(nickname.phrase);
    if (!phrase || seen.has(phrase)) return [];
    return [{ phrase, words: phrase.split(" ").filter(Boolean), sets: nickname.sets }];
  });
  return [...aliases, ...extra].sort((a, b) => b.words.length - a.words.length || b.phrase.length - a.phrase.length);
}

const globalCache = globalThis as unknown as { __charsiCatalog?: IndexedCatalog };

function readCatalogFile(file: string): CatalogFile | null {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as CatalogFile;
}

/**
 * Every Latin token a card can be found by: its name, its English alias
 * (Japanese cards), and its precomputed search tokens (romaji, species
 * name, nicknames). The Japanese name itself normalizes to nothing — the
 * alias and search tokens are what make a Japanese card findable in
 * English. The resolver scores against this same set, so the index and
 * the scorer never disagree.
 */
export function catalogSearchTokens(card: CatalogCard): string[] {
  const tokens: string[] = [];
  for (const text of [card.name, card.alias ?? "", ...(card.search ?? [])]) {
    // Catalog names carry the ★ glyph for gold-star cards ("Espeon ★"),
    // and normalize() strips it, so "gold" and "star" never became search
    // tokens and "gold star espeon" matched nothing. Expand the glyphs
    // the same way searchCardName does for eBay phrases.
    const expanded = text.replace(/★/g, " gold star ").replace(/☆/g, " star ");
    for (const token of normalize(expanded).split(" ").filter(Boolean)) {
      if (!tokens.includes(token)) tokens.push(token);
    }
  }
  return tokens;
}

/**
 * The tokens of the card's display name only (English alias when one
 * exists, otherwise the catalog name). Search tokens (romaji, species
 * fallbacks, nicknames) are for matching, not for judging how close a
 * query is to the name — scoring the similarity ratio against the full
 * search list double-punishes cards that carry extra search tokens.
 */
export function cardDisplayTokens(card: CatalogCard): string[] {
  return normalize(card.alias ?? card.name)
    .split(" ")
    .filter(Boolean);
}

export function getCatalog(): IndexedCatalog {
  if (globalCache.__charsiCatalog) return globalCache.__charsiCatalog;
  const dir = path.join(process.cwd(), "data/catalog");
  // The Japanese catalog ships sharded (pokemon-ja-01.json, -02.json, ...)
  // because the single 5 MB file exceeds the snapshot push gateway's
  // request-body limit. Read the chunks when they exist; otherwise fall
  // back to the single file for local builds that have not been sharded
  // yet. Never read both — that would double-count every Japanese card.
  const chunkNames = fs
    .readdirSync(dir)
    .filter((name) => /^pokemon-ja-\d+\.json$/.test(name))
    .sort();
  const jaFiles =
    chunkNames.length > 0 ? chunkNames : fs.existsSync(path.join(dir, "pokemon-ja.json")) ? ["pokemon-ja.json"] : [];
  const files = [readCatalogFile(path.join(dir, "pokemon.json")), ...jaFiles.map((name) => readCatalogFile(path.join(dir, name)))].filter(
    (file): file is CatalogFile => file !== null,
  );
  if (files.length === 0) throw new Error("No catalog file found under data/catalog");
  const raw: CatalogFile = {
    sets: files.flatMap((file) => file.sets),
    aliases: files.flatMap((file) => file.aliases),
    cards: files.flatMap((file) => file.cards),
  };
  const sets = new Map(raw.sets.map((set) => [set.id, set]));
  const tokenIndex = new Map<string, number[]>();
  const setIndex = new Map<string, number[]>();
  const words = new Set<string>();

  raw.cards.forEach((card, index) => {
    for (const token of catalogSearchTokens(card)) {
      if (token.length < 2) continue;
      const bucket = tokenIndex.get(token);
      if (bucket) bucket.push(index);
      else tokenIndex.set(token, [index]);
      if (token.length >= 5) words.add(token);
    }
    const inSet = setIndex.get(card.set);
    if (inSet) inSet.push(index);
    else setIndex.set(card.set, [index]);
  });

  const dictionary = new Map<string, string[]>();
  for (const word of words) {
    const letter = word[0] ?? "";
    const bucket = dictionary.get(letter);
    if (bucket) bucket.push(word);
    else dictionary.set(letter, [word]);
  }

  const aliases = withNicknames(
    raw.aliases
      .map((alias) => {
        const phrase = normalize(alias.phrase);
        return { phrase, words: phrase.split(" ").filter(Boolean), sets: alias.sets };
      })
      .filter((alias) => alias.words.length > 0),
  );

  globalCache.__charsiCatalog = { cards: raw.cards, sets, aliases, tokenIndex, dictionary, setIndex };
  return globalCache.__charsiCatalog;
}

export function toPublic(catalog: IndexedCatalog, card: CatalogCard): PublicCard {
  const set = catalog.sets.get(card.set);
  const language = card.lang ?? "en";
  const name = card.alias ?? card.name;
  const setName = set?.alias ?? set?.name ?? card.set;
  // Japanese cards TCGdex has no art for get a best-effort Limitless scan
  // URL (see ja-images.ts). A URL that 404s degrades to the name tile in
  // CardPicture; a card with a TCGdex image keeps it.
  const fallback =
    card.lang === "ja" && !card.small
      ? limitlessJaImageUrl({ setCode: set?.code ?? "", number: card.num, releaseDate: set?.released ?? "" })
      : null;
  return {
    id: card.id,
    name,
    supertype: card.super,
    subtypes: card.subs,
    hp: card.hp,
    types: card.types,
    setId: card.set,
    setName,
    setCode: set?.code ?? "",
    series: set?.series ?? "",
    number: card.num,
    printedTotal: set?.printed ?? 0,
    rarity: card.rarity,
    artist: card.artist,
    dex: card.dex,
    regulation: card.reg,
    small: card.small || fallback || "",
    large: card.large || card.small || fallback || "",
    attacks: card.attacks,
    standard: card.standard,
    expanded: card.expanded,
    releaseDate: card.released ?? set?.released ?? "",
    symbol: set?.symbol ?? "",
    language,
    nativeName: card.alias ? card.name : undefined,
    nativeSetName: set?.alias ? set.name : undefined,
  };
}
