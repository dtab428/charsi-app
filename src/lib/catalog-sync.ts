import fs from "node:fs";
import path from "node:path";
import type { CatalogCard, CatalogSet } from "./types";

/**
 * New-set auto-index: the catalog is file-based and baked into the
 * deployment bundle, so a Vercel cron cannot update data/catalog/*.json
 * at runtime (serverless filesystem is ephemeral). Instead this cron
 * detects sets that exist upstream but not in the catalog, builds the
 * updated catalog files in memory (new set's cards + set entry +
 * aliases, JA re-sharded), and opens a GitHub PR with them. Merging
 * the PR is what lands the cards in the next deploy — a newly ingested
 * card then resolves by name/set/number with no further work.
 *
 * Sources (same as the hand-run builders):
 * - EN: PokemonTCG/pokemon-tcg-data — sets/en.json + cards/en/{id}.json
 *   via GitHub raw (see scripts/build-catalog.py for the data shape).
 * - JA: TCGdex /v2/ja/ — /sets, /cards (list), /sets/{id} and
 *   /cards/{id} details (see scripts/build-catalog-ja.py).
 *
 * Idempotency: the diff is by set id — a set id already in the catalog
 * is never re-added, and per-card dedup is by card id. A set id already
 * listed with zero local cards whose upstream cards list now has cards
 * is a backfill (same ingest path, cards only). An upstream set with
 * zero fetchable cards is skipped, never ingested empty — TCGdex's
 * set-list cardCount is not trusted for this (Dec 26: the 80 empty JA
 * sets report cardCount.total > 0 while /v2/ja/cards returns none of
 * their cards, so the cards list is the source of truth).
 *
 * Bounded: only sets in the diff are fetched (usually zero or one),
 * at most MAX_SETS_PER_RUN sets and MAX_CARDS_PER_RUN cards per run;
 * the rest waits for the next daily run.
 *
 * PR creation needs GITHUB_CATALOG_TOKEN (a fine-grained token with
 * contents:write + pull_requests:write on dtab428/charsi-app, set in
 * Vercel; Dan provides it via the Secure Vault — never in chat, code,
 * or a command line). When it is absent the run still does the diff +
 * ingest build, logs the result, and reports pr: "not-configured"
 * instead of failing. GITHUB_CATALOG_REPO overrides the repo
 * (default dtab428/charsi-app).
 */

export const EN_SETS_URL =
  "https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/sets/en.json";
export const EN_CARDS_URL = (setId: string) =>
  `https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/cards/en/${setId}.json`;
export const JA_SETS_URL = "https://api.tcgdex.net/v2/ja/sets";
export const JA_CARDS_URL = "https://api.tcgdex.net/v2/ja/cards";
export const JA_SET_URL = (setId: string) => `https://api.tcgdex.net/v2/ja/sets/${setId}`;
export const JA_CARD_URL = (cardId: string) => `https://api.tcgdex.net/v2/ja/cards/${cardId}`;

export const MAX_SETS_PER_RUN = 2;
export const MAX_CARDS_PER_RUN = 500;
export const JA_CARDS_PER_CHUNK = 2200;
export const DEFAULT_GITHUB_REPO = "dtab428/charsi-app";

/** Small concurrency for TCGdex per-card detail fetches (same as the hand-run fetcher). */
const JA_DETAIL_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------- types

export type CatalogFile = {
  game?: string;
  generatedFrom?: string;
  chunk?: number;
  chunks?: number;
  cardCount: number;
  sets: CatalogSet[];
  aliases: { phrase: string; sets: string[] }[];
  cards: CatalogCard[];
};

type Loose = Record<string, unknown>;

function asRecord(value: unknown): Loose {
  return value && typeof value === "object" ? (value as Loose) : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export type UpstreamEnSet = {
  id: string;
  name: string;
  series: string;
  ptcgoCode: string;
  printedTotal: number;
  total: number;
  releaseDate: string;
  symbol: string;
};

export type UpstreamJaSet = {
  id: string;
  name: string;
  official: number;
  total: number;
};

export type JaCardListEntry = { id: string; localId: string; name: string };

export type NewSetSummary = {
  lang: "en" | "ja";
  id: string;
  name: string;
  released: string;
  cards: number;
  /** JA only: TCGdex carried no logo/symbol for the set, so symbol stays "". */
  symbolMissing: boolean;
  sampleCards: { id: string; name: string; num: string }[];
};

export type CatalogSyncResult = {
  ok: boolean;
  checked: number;
  newSets: NewSetSummary[];
  filledSets: NewSetSummary[];
  skipped: { lang: "en" | "ja"; id: string; reason: string }[];
  cardsAdded: number;
  pr:
    | "none"
    | "dry-run"
    | "not-configured"
    | { status: "created" | "exists"; number: number; url: string };
  dryRun: boolean;
  errors: string[];
};

// ---------------------------------------------------------------- norm

/** Same normalization as scripts/build-catalog.py's norm(). */
export function normPhrase(value: string): string {
  return value
    .toLowerCase()
    .replace(/é/g, "e")
    .replace(/[—–]/g, " ")
    .replace(/'/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

function sortAliases(aliases: { phrase: string; sets: string[] }[]): { phrase: string; sets: string[] }[] {
  return [...aliases].sort((a, b) => {
    const aWords = a.phrase.split(" ").length;
    const bWords = b.phrase.split(" ").length;
    return bWords - aWords || b.phrase.length - a.phrase.length || (a.phrase < b.phrase ? -1 : a.phrase > b.phrase ? 1 : 0);
  });
}

function mergeAliases(
  aliases: { phrase: string; sets: string[] }[],
  additions: { phrase: string; sets: string[] }[],
): { phrase: string; sets: string[] }[] {
  const byPhrase = new Map(aliases.map((alias) => [alias.phrase, [...alias.sets]]));
  for (const addition of additions) {
    const phrase = normPhrase(addition.phrase);
    if (!phrase) continue;
    const bucket = byPhrase.get(phrase) ?? [];
    for (const setId of addition.sets) if (!bucket.includes(setId)) bucket.push(setId);
    byPhrase.set(phrase, bucket);
  }
  return sortAliases([...byPhrase.entries()].map(([phrase, sets]) => ({ phrase, sets })));
}

// ---------------------------------------------------------------- diff

/** Upstream set ids that are not in the catalog at all. */
export function diffNewSets(upstreamIds: string[], catalogIds: Set<string>): string[] {
  return upstreamIds.filter((id) => !catalogIds.has(id));
}

/**
 * Sets already listed in the catalog with zero local cards whose
 * upstream cards list now has cards — the backfill case (e.g. one of
 * the 80 TCGdex sets that shipped empty). Returns {setId, cardCount}.
 */
export function diffBackfillSets(
  upstreamCardsBySet: Map<string, number>,
  catalogSets: { id: string; cardCount: number }[],
): { setId: string; cardCount: number }[] {
  return catalogSets
    .filter((set) => set.cardCount === 0 && (upstreamCardsBySet.get(set.id) ?? 0) > 0)
    .map((set) => ({ setId: set.id, cardCount: upstreamCardsBySet.get(set.id) ?? 0 }));
}

// ---------------------------------------------------------------- EN rows

export function buildEnSetRow(set: UpstreamEnSet): CatalogSet {
  return {
    id: set.id,
    name: set.name,
    series: set.series,
    code: set.ptcgoCode,
    printed: set.printedTotal,
    total: set.total,
    released: set.releaseDate,
    symbol: set.symbol,
  };
}

export function parseEnSet(raw: unknown): UpstreamEnSet | null {
  const set = asRecord(raw);
  const id = asString(set.id);
  if (!id) return null;
  const images = asRecord(set.images);
  return {
    id,
    name: asString(set.name),
    series: asString(set.series),
    ptcgoCode: asString(set.ptcgoCode),
    printedTotal: asNumber(set.printedTotal),
    total: asNumber(set.total),
    releaseDate: asString(set.releaseDate),
    symbol: asString(images.symbol),
  };
}

/** Same row shape as scripts/build-catalog.py. */
export function buildEnCardRow(card: unknown, setId: string): CatalogCard | null {
  const raw = asRecord(card);
  const id = asString(raw.id);
  if (!id) return null;
  const images = asRecord(raw.images);
  const legal = asRecord(raw.legalities);
  const dexNums = (Array.isArray(raw.nationalPokedexNumbers) ? raw.nationalPokedexNumbers : []).filter(
    (n): n is number => typeof n === "number",
  );
  const attacks = (Array.isArray(raw.attacks) ? raw.attacks : [])
    .map((attack) => asString(asRecord(attack).name))
    .filter(Boolean)
    .slice(0, 3);
  return {
    id,
    name: asString(raw.name),
    super: asString(raw.supertype),
    subs: asStringArray(raw.subtypes),
    hp: asString(raw.hp),
    types: asStringArray(raw.types),
    set: setId,
    num: asString(raw.number),
    rarity: asString(raw.rarity),
    artist: asString(raw.artist),
    dex: dexNums.length > 0 ? dexNums[0] : null,
    reg: asString(raw.regulationMark),
    small: asString(images.small),
    large: asString(images.large) || asString(images.small),
    attacks,
    standard: asString(legal.standard),
    expanded: asString(legal.expanded),
  };
}

function enSetAliases(set: UpstreamEnSet): { phrase: string; sets: string[] }[] {
  return [
    { phrase: set.name, sets: [set.id] },
    ...(set.ptcgoCode ? [{ phrase: set.ptcgoCode, sets: [set.id] }] : []),
    { phrase: set.id, sets: [set.id] },
  ];
}

// ---------------------------------------------------------------- JA romaji

// Hepburn transliteration for katakana/hiragana — a direct port of
// scripts/build-catalog-ja.py's romaji(). Search tokens only.
const KANA: Record<string, string> = {
  ア: "a", イ: "i", ウ: "u", エ: "e", オ: "o",
  カ: "ka", キ: "ki", ク: "ku", ケ: "ke", コ: "ko",
  サ: "sa", シ: "shi", ス: "su", セ: "se", ソ: "so",
  タ: "ta", チ: "chi", ツ: "tsu", テ: "te", ト: "to",
  ナ: "na", ニ: "ni", ヌ: "nu", ネ: "ne", ノ: "no",
  ハ: "ha", ヒ: "hi", フ: "fu", ヘ: "he", ホ: "ho",
  マ: "ma", ミ: "mi", ム: "mu", メ: "me", モ: "mo",
  ヤ: "ya", ユ: "yu", ヨ: "yo",
  ラ: "ra", リ: "ri", ル: "ru", レ: "re", ロ: "ro",
  ワ: "wa", ヲ: "wo", ン: "n",
  ガ: "ga", ギ: "gi", グ: "gu", ゲ: "ge", ゴ: "go",
  ザ: "za", ジ: "ji", ズ: "zu", ゼ: "ze", ゾ: "zo",
  ダ: "da", ヂ: "ji", ヅ: "zu", デ: "de", ド: "do",
  バ: "ba", ビ: "bi", ブ: "bu", ベ: "be", ボ: "bo",
  パ: "pa", ピ: "pi", プ: "pu", ペ: "pe", ポ: "po",
  ヴ: "vu",
};

const DIGRAPH: Record<string, string> = {
  キャ: "kya", キュ: "kyu", キョ: "kyo",
  シャ: "sha", シュ: "shu", ショ: "sho",
  チャ: "cha", チュ: "chu", チョ: "cho",
  ニャ: "nya", ニュ: "nyu", ニョ: "nyo",
  ヒャ: "hya", ヒュ: "hyu", ヒョ: "hyo",
  ミャ: "mya", ミュ: "myu", ミョ: "myo",
  リャ: "rya", リュ: "ryu", リョ: "ryo",
  ギャ: "gya", ギュ: "gyu", ギョ: "gyo",
  ジャ: "ja", ジュ: "ju", ジョ: "jo",
  ヂャ: "ja", ヂュ: "ju", ヂョ: "jo",
  ビャ: "bya", ビュ: "byu", ビョ: "byo",
  ピャ: "pya", ピュ: "pyu", ピョ: "pyo",
  ファ: "fa", フィ: "fi", フェ: "fe", フォ: "fo", フュ: "fyu",
  ティ: "ti", ディ: "di",
  ウィ: "wi", ウェ: "we", ウォ: "wo",
  ヴァ: "va", ヴィ: "vi", ヴェ: "ve", ヴォ: "vo",
  チェ: "che", シェ: "she", ジェ: "je",
  ツァ: "tsa", ツィ: "tsi", ツェ: "tse", ツォ: "tso",
  イェ: "ye",
};

const VOWELS = "aiueo";

export function romajiJa(text: string): string {
  const kata = [...text]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x3041 && code <= 0x3096 ? String.fromCodePoint(code + 0x60) : char;
    })
    .join("");
  const out: string[] = [];
  let current = "";
  let currentKind: string | null = null;
  const push = (piece: string, kind: string) => {
    if (current && currentKind !== kind) {
      out.push(current);
      current = "";
    }
    current += piece;
    currentKind = kind;
  };
  const flush = () => {
    if (current) {
      out.push(current);
      current = "";
      currentKind = null;
    }
  };
  let i = 0;
  while (i < kata.length) {
    const char = kata[i];
    const two = kata.slice(i, i + 2);
    if (char === "の" || char === "ノ") {
      flush();
      i += 1;
      continue;
    }
    if (DIGRAPH[two]) {
      push(DIGRAPH[two], "kana");
      i += 2;
      continue;
    }
    if (char === "ッ" || char === "っ") {
      const nxt = kata[i + 1] ?? "";
      const nxtTwo = kata.slice(i + 1, i + 3);
      const nxtSound = DIGRAPH[nxtTwo] || KANA[nxt] || "";
      if (nxtSound && !VOWELS.includes(nxtSound[0])) push(nxtSound[0], "kana");
      i += 1;
      continue;
    }
    if (char === "ー") {
      if (current && VOWELS.includes(current[current.length - 1])) current += current[current.length - 1];
      i += 1;
      continue;
    }
    if (KANA[char]) {
      push(KANA[char], "kana");
      i += 1;
      continue;
    }
    if (/[A-Za-z0-9]/.test(char)) {
      push(char.toLowerCase(), "latin");
      i += 1;
      continue;
    }
    flush();
    i += 1;
  }
  flush();
  return out.join(" ");
}

// ---------------------------------------------------------------- JA rows

const JA_SUFFIXES = new Set(["ex", "gx", "v", "vmax", "vstar", "break", "mega", "lv.x", "x", "δ", "◇", "★", "☆"]);
const JA_PREFIXES = new Set(["dark", "light", "shining", "crystal"]);
const LATIN_SUFFIX_DISPLAY: Record<string, string> = {
  ex: "ex", gx: "GX", v: "V", vmax: "VMAX", vstar: "VSTAR", "lv.x": "LV.X",
};

function stripTokenEnds(token: string): string {
  return token.replace(/^[.']+/, "").replace(/[.']+$/, "");
}

function baseName(name: string): string {
  const tokens = name.split(" ");
  while (tokens.length > 0 && JA_PREFIXES.has(stripTokenEnds(tokens[0]).toLowerCase())) tokens.shift();
  while (tokens.length > 0 && JA_SUFFIXES.has(stripTokenEnds(tokens[tokens.length - 1]).toLowerCase())) tokens.pop();
  return tokens.join(" ");
}

/** dex number -> most common base English species name in the EN catalog. */
export function speciesMapFromEnCards(enCards: CatalogCard[]): Map<number, string> {
  const votes = new Map<number, Map<string, number>>();
  for (const card of enCards) {
    const dex = card.dex;
    const name = card.name || "";
    if (!dex || !name) continue;
    if (name.includes("'s") || name.includes("&")) continue;
    const base = baseName(name);
    if (!base) continue;
    const bucket = votes.get(dex) ?? new Map<string, number>();
    bucket.set(base, (bucket.get(base) ?? 0) + 1);
    votes.set(dex, bucket);
  }
  const map = new Map<number, string>();
  for (const [dex, bucket] of votes) {
    let best = "";
    let bestCount = 0;
    for (const [name, count] of bucket) if (count > bestCount) {
      best = name;
      bestCount = count;
    }
    if (best) map.set(dex, best);
  }
  return map;
}

function latinSuffixes(name: string): string[] {
  const found: string[] = [];
  for (const match of name.matchAll(/[A-Za-z][A-Za-z.]*/g)) {
    const display = LATIN_SUFFIX_DISPLAY[match[0].toLowerCase()];
    if (display && !found.includes(display)) found.push(display);
  }
  return found;
}

export type JaCurated = {
  cards: Record<string, { alias?: string; search?: string[] }>;
  sets: Record<string, { alias?: string; phrases?: string[] }>;
  trainers: Record<string, string>;
  adjectives: Record<string, string>;
  images: Record<string, string>;
};

export type JaCardBuildContext = {
  species: Map<number, string>;
  curated: JaCurated;
  enSetIds: Set<string>;
};

/** TCGdex set detail may carry a logo/symbol — take it when present, else "". Never invent a URL. */
export function jaSetSymbol(detail: unknown): string {
  const raw = asRecord(detail);
  const images = asRecord(raw.images);
  for (const value of [images.symbol, images.logo, raw.logo, raw.symbol]) {
    const url = asString(value);
    if (url) return url;
  }
  return "";
}

export function parseJaSet(raw: unknown): UpstreamJaSet | null {
  const set = asRecord(raw);
  const id = asString(set.id);
  if (!id) return null;
  const cardCount = asRecord(set.cardCount);
  return {
    id,
    name: asString(set.name),
    official: asNumber(cardCount.official),
    total: asNumber(cardCount.total),
  };
}

/** Same set-row shape as scripts/build-catalog-ja.py (symbol "" unless TCGdex carries one). */
export function buildJaSetRow(entry: UpstreamJaSet, detail: unknown, curated: JaCurated): CatalogSet {
  const raw = asRecord(detail);
  const serie = asRecord(raw.serie);
  const aliasEntry = curated.sets[entry.id] ?? {};
  const row: CatalogSet = {
    id: `ja-${entry.id}`,
    name: entry.name,
    series: asString(serie.name),
    code: entry.id,
    printed: entry.official,
    total: entry.total,
    released: asString(raw.releaseDate),
    symbol: jaSetSymbol(detail),
    lang: "ja",
  };
  if (aliasEntry.alias) row.alias = aliasEntry.alias;
  return row;
}

/** Alias phrases for a JA set, mirroring build-catalog-ja.py. */
export function jaSetAliasPhrases(entry: UpstreamJaSet, ctx: JaCardBuildContext): string[] {
  const phrases: string[] = [];
  const aliasEntry = ctx.curated.sets[entry.id] ?? {};
  for (const phrase of aliasEntry.phrases ?? []) phrases.push(phrase);
  if (![...ctx.enSetIds].some((id) => id.toLowerCase() === entry.id.toLowerCase())) phrases.push(entry.id);
  phrases.push(romajiJa(entry.name));
  if (aliasEntry.alias) phrases.push(aliasEntry.alias);
  return phrases;
}

/** Same card-row shape as scripts/build-catalog-ja.py. */
export function buildJaCardRow(
  entry: JaCardListEntry,
  detail: unknown,
  ctx: JaCardBuildContext,
): CatalogCard | null {
  const tid = entry.id;
  const local = entry.localId;
  const setTid = tid.includes("-") ? tid.slice(0, tid.lastIndexOf("-")) : tid;
  const setId = `ja-${setTid}`;
  const raw = asRecord(detail);
  if (asRecord(raw)._missing) return buildJaCardRow(entry, {}, ctx);
  const name = asString(raw.name) || entry.name;
  const dexIds = (Array.isArray(raw.dexId) ? raw.dexId : []).filter((d): d is number => typeof d === "number");
  const dex = dexIds.length > 0 ? dexIds[0] : null;
  const image = asString(raw.image) || asString(asRecord(entry).image);
  const small = image ? `${image}/low.png` : "";
  const large = image ? `${image}/high.png` : "";
  const override = ctx.curated.images[`ja-${tid}`];
  const finalSmall = override && !image ? override : small;
  const finalLarge = override && !image ? override : large;

  let rarity = asString(raw.rarity);
  if (rarity === "None") rarity = "";
  const speciesNames = dexIds.map((d) => ctx.species.get(d)).filter((s): s is string => Boolean(s));
  const speciesDisplay = [...new Set(speciesNames)].join(" & ");
  const suffix = latinSuffixes(name).join(" ");
  const displaySpecies = speciesDisplay ? `${speciesDisplay} ${suffix}`.trim() : "";

  let alias: string | null = null;
  const curatedCard = ctx.curated.cards[tid] ?? {};
  if (curatedCard.alias) {
    alias = curatedCard.alias;
  } else {
    const trainerMatch = /^(.+)の(.+)$/.exec(name);
    if (trainerMatch && dex) {
      const prefix = trainerMatch[1];
      if (ctx.curated.trainers[prefix]) alias = `${ctx.curated.trainers[prefix]}'s ${displaySpecies}`.trim();
      else if (ctx.curated.adjectives[prefix]) alias = `${ctx.curated.adjectives[prefix]} ${displaySpecies}`.trim();
    }
    if (!alias && dex) {
      for (const [prefix, english] of Object.entries(ctx.curated.adjectives)) {
        if (name.startsWith(prefix) && name.length > prefix.length) {
          alias = `${english} ${displaySpecies}`.trim();
          break;
        }
      }
    }
    if (!alias && displaySpecies) alias = displaySpecies;
  }

  const searchTokens: string[] = [];
  for (const text of [alias ?? "", speciesDisplay, romajiJa(name), (curatedCard.search ?? []).join(" ")]) {
    for (const token of normPhrase(text).split(" ")) {
      if (token.length >= 2 && token !== "no" && !searchTokens.includes(token)) searchTokens.push(token);
    }
  }

  const category = asString(raw.category);
  const superMap: Record<string, string> = { Pokemon: "Pokémon", Trainer: "Trainer", Energy: "Energy" };
  const legal = asRecord(raw.legal);
  const legality = (value: unknown) => (value === true || (typeof value === "string" && value.toLowerCase() === "legal") ? "Legal" : "");
  const attacks: string[] = [];
  for (const attack of Array.isArray(raw.attacks) ? raw.attacks : []) {
    const attackName = asRecord(attack).name;
    const attackText =
      typeof attackName === "string" ? attackName : asString(asRecord(attackName).ja) || asString(asRecord(attackName).en);
    if (attackText) attacks.push(attackText);
    if (attacks.length >= 3) break;
  }

  const row: CatalogCard = {
    id: `ja-${tid}`,
    name,
    super: superMap[category] ?? "",
    subs: asString(raw.stage) ? [asString(raw.stage)] : [],
    hp: raw.hp !== null && raw.hp !== undefined ? String(raw.hp) : "",
    types: asStringArray(raw.types),
    set: setId,
    num: local,
    rarity,
    artist: asString(raw.illustrator),
    dex,
    reg: asString(raw.regulationMark),
    small: finalSmall,
    large: finalLarge,
    attacks,
    standard: legality(legal.standard),
    expanded: legality(legal.expanded),
    lang: "ja",
  };
  if (alias) row.alias = alias;
  if (searchTokens.length > 0) row.search = searchTokens;
  return row;
}

// ---------------------------------------------------------------- ingest

/**
 * Append new EN sets to the EN catalog file (in memory). Set ids already
 * present are never re-added; card ids already present are never
 * re-added. Returns the updated file plus counts.
 */
export function applyEnIngest(
  file: CatalogFile,
  ingested: { set: CatalogSet; aliases: { phrase: string; sets: string[] }[]; cards: CatalogCard[] }[],
): { file: CatalogFile; setsAdded: number; cardsAdded: number } {
  const sets = [...file.sets];
  const setIds = new Set(sets.map((set) => set.id));
  const cards = [...file.cards];
  const cardIds = new Set(cards.map((card) => card.id));
  let aliases = [...file.aliases];
  let setsAdded = 0;
  let cardsAdded = 0;
  for (const item of ingested) {
    if (!setIds.has(item.set.id)) {
      sets.push(item.set);
      setIds.add(item.set.id);
      setsAdded += 1;
    }
    aliases = mergeAliases(aliases, item.aliases);
    for (const card of item.cards) {
      if (cardIds.has(card.id)) continue;
      cards.push(card);
      cardIds.add(card.id);
      cardsAdded += 1;
    }
  }
  return { file: { ...file, sets, aliases, cards, cardCount: cards.length }, setsAdded, cardsAdded };
}

/** Merge JA shard files back into one payload (sets/cards in chunk order, aliases from chunk 01). */
export function mergeJaShards(chunks: CatalogFile[]): CatalogFile {
  return {
    game: chunks[0]?.game ?? "pokemon",
    generatedFrom: chunks[0]?.generatedFrom ?? "TCGdex /v2/ja (api.tcgdex.net)",
    cardCount: chunks.reduce((sum, chunk) => sum + chunk.cards.length, 0),
    sets: chunks.flatMap((chunk) => chunk.sets),
    aliases: chunks.flatMap((chunk) => chunk.aliases),
    cards: chunks.flatMap((chunk) => chunk.cards),
  };
}

/**
 * Split a merged JA payload into per-group chunk files — a direct port
 * of scripts/shard-catalog-ja.py (2200 cards per chunk, sets never
 * split across chunks, all aliases in chunk 01). Re-sharding unchanged
 * data must reproduce the committed chunks byte for byte (covered by
 * the shard-parity test), so a re-shard only rewrites chunks that
 * actually changed.
 */
export function shardJaCatalog(payload: CatalogFile): { name: string; content: string }[] {
  const cardsBySet = new Map<string, CatalogCard[]>();
  for (const card of payload.cards) {
    const bucket = cardsBySet.get(card.set) ?? [];
    bucket.push(card);
    cardsBySet.set(card.set, bucket);
  }
  const setsById = new Map(payload.sets.map((set) => [set.id, set]));
  const orderedSetIds = payload.sets.map((set) => set.id);
  const chunks: CatalogFile[] = [];
  let current: CatalogFile = { cardCount: 0, sets: [], aliases: [], cards: [] };
  for (const setId of orderedSetIds) {
    const setCards = cardsBySet.get(setId) ?? [];
    if (current.cards.length > 0 && current.cards.length + setCards.length > JA_CARDS_PER_CHUNK) {
      chunks.push(current);
      current = { cardCount: 0, sets: [], aliases: [], cards: [] };
    }
    const set = setsById.get(setId);
    if (set) current.sets.push(set);
    current.cards.push(...setCards);
  }
  if (current.cards.length > 0 || current.sets.length > 0) chunks.push(current);
  if (chunks.length === 0) chunks.push(current);
  chunks[0].aliases = payload.aliases;
  return chunks.map((chunk, index) => {
    const out: CatalogFile = {
      game: payload.game ?? "pokemon",
      generatedFrom: payload.generatedFrom ?? "TCGdex /v2/ja (api.tcgdex.net)",
      chunk: index + 1,
      chunks: chunks.length,
      cardCount: chunk.cards.length,
      sets: chunk.sets,
      aliases: chunk.aliases,
      cards: chunk.cards,
    };
    return { name: `pokemon-ja-${String(index + 1).padStart(2, "0")}.json`, content: JSON.stringify(out) };
  });
}

/**
 * Append new JA sets to the merged JA payload (in memory). Set ids
 * already present are never re-added; card ids already present are
 * never re-added. Backfilled sets (already listed, zero cards) only
 * gain cards.
 */
export function applyJaIngest(
  payload: CatalogFile,
  ingested: { set: CatalogSet | null; aliases: { phrase: string; sets: string[] }[]; cards: CatalogCard[] }[],
): { payload: CatalogFile; setsAdded: number; cardsAdded: number } {
  const sets = [...payload.sets];
  const setIds = new Set(sets.map((set) => set.id));
  const cards = [...payload.cards];
  const cardIds = new Set(cards.map((card) => card.id));
  let aliases = [...payload.aliases];
  let setsAdded = 0;
  let cardsAdded = 0;
  for (const item of ingested) {
    if (item.set && !setIds.has(item.set.id)) {
      sets.push(item.set);
      setIds.add(item.set.id);
      setsAdded += 1;
    }
    aliases = mergeAliases(aliases, item.aliases);
    for (const card of item.cards) {
      if (cardIds.has(card.id)) continue;
      cards.push(card);
      cardIds.add(card.id);
      cardsAdded += 1;
    }
  }
  return { payload: { ...payload, sets, aliases, cards, cardCount: cards.length }, setsAdded, cardsAdded };
}

// ---------------------------------------------------------------- local catalog reads

export type LocalCatalogs = {
  en: CatalogFile;
  enRaw: string;
  jaChunks: { name: string; file: CatalogFile; raw: string }[];
  jaMerged: CatalogFile;
  curated: JaCurated;
};

function readJsonFile(file: string): { parsed: CatalogFile; raw: string } | null {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, "utf8");
  return { parsed: JSON.parse(raw) as CatalogFile, raw };
}

export function loadLocalCatalogs(catalogDir: string): LocalCatalogs {
  const enRead = readJsonFile(path.join(catalogDir, "pokemon.json"));
  if (!enRead) throw new Error("No catalog file found under data/catalog");
  const chunkNames = fs
    .readdirSync(catalogDir)
    .filter((name) => /^pokemon-ja-\d+\.json$/.test(name))
    .sort();
  const jaChunks: LocalCatalogs["jaChunks"] = [];
  for (const name of chunkNames) {
    const read = readJsonFile(path.join(catalogDir, name));
    if (read) jaChunks.push({ name, file: read.parsed, raw: read.raw });
  }
  if (jaChunks.length === 0) {
    const single = readJsonFile(path.join(catalogDir, "pokemon-ja.json"));
    if (single) jaChunks.push({ name: "pokemon-ja.json", file: single.parsed, raw: single.raw });
  }
  const curatedPath = path.join(catalogDir, "ja-aliases.json");
  const curatedRaw = fs.existsSync(curatedPath)
    ? (JSON.parse(fs.readFileSync(curatedPath, "utf8")) as Loose)
    : {};
  const curated: JaCurated = {
    cards: (curatedRaw.cards as JaCurated["cards"]) ?? {},
    sets: (curatedRaw.sets as JaCurated["sets"]) ?? {},
    trainers: (curatedRaw.trainers as JaCurated["trainers"]) ?? {},
    adjectives: (curatedRaw.adjectives as JaCurated["adjectives"]) ?? {},
    images: (curatedRaw.images as JaCurated["images"]) ?? {},
  };
  return {
    en: enRead.parsed,
    enRaw: enRead.raw,
    jaChunks,
    jaMerged: mergeJaShards(jaChunks.map((chunk) => chunk.file)),
    curated,
  };
}

// ---------------------------------------------------------------- fetch helpers

async function fetchJson(url: string, fetchFn: typeof fetch): Promise<unknown> {
  const response = await fetchFn(url, {
    headers: { "user-agent": "charsi-catalog-sync/1.0", accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GET ${url} -> HTTP ${response.status}`);
  return (await response.json()) as unknown;
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------- GitHub PR

export type GitHubFileUpdate = { path: string; content: string };

export type GitHubPrResult = { status: "created" | "exists"; number: number; url: string };

async function githubApi(
  token: string,
  repo: string,
  method: string,
  apiPath: string,
  body: unknown,
  fetchFn: typeof fetch,
): Promise<{ status: number; json: Loose }> {
  const response = await fetchFn(`https://api.github.com${apiPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "charsi-catalog-sync/1.0",
      "content-type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  let json: Loose = {};
  try {
    json = (await response.json()) as Loose;
  } catch {
    json = {};
  }
  return { status: response.status, json };
}

/**
 * Open a PR with the updated catalog files. If an open PR already
 * exists for the same head branch, return it instead of opening a
 * duplicate. If the branch already exists (a previous run created it
 * but the PR step failed), update the files on it and open the PR.
 */
export async function openCatalogPr(opts: {
  token: string;
  repo: string;
  baseBranch?: string;
  branch: string;
  files: GitHubFileUpdate[];
  title: string;
  body: string;
  fetchFn?: typeof fetch;
}): Promise<GitHubPrResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const baseBranch = opts.baseBranch ?? "main";
  const owner = opts.repo.split("/")[0];
  const existing = await githubApi(
    opts.token,
    opts.repo,
    "GET",
    `/repos/${opts.repo}/pulls?state=open&head=${encodeURIComponent(owner)}:${encodeURIComponent(opts.branch)}`,
    undefined,
    fetchFn,
  );
  if (existing.status === 200 && Array.isArray(existing.json) && existing.json.length > 0) {
    const pr = asRecord((existing.json as unknown[])[0]);
    return { status: "exists", number: asNumber(pr.number), url: asString(pr.html_url) };
  }
  const base = await githubApi(opts.token, opts.repo, "GET", `/repos/${opts.repo}/git/ref/heads/${baseBranch}`, undefined, fetchFn);
  if (base.status !== 200) throw new Error(`GitHub: cannot read ${baseBranch} ref (HTTP ${base.status})`);
  const baseSha = asString(asRecord(base.json.object).sha);
  if (!baseSha) throw new Error("GitHub: main ref has no sha");
  const ref = await githubApi(opts.token, opts.repo, "POST", `/repos/${opts.repo}/git/refs`, { ref: `refs/heads/${opts.branch}`, sha: baseSha }, fetchFn);
  if (ref.status !== 201 && ref.status !== 422) {
    throw new Error(`GitHub: cannot create branch ${opts.branch} (HTTP ${ref.status})`);
  }
  for (const file of opts.files) {
    const current = await githubApi(
      opts.token,
      opts.repo,
      "GET",
      `/repos/${opts.repo}/contents/${file.path}?ref=${encodeURIComponent(opts.branch)}`,
      undefined,
      fetchFn,
    );
    const sha = current.status === 200 ? asString(current.json.sha) : undefined;
    const put = await githubApi(opts.token, opts.repo, "PUT", `/repos/${opts.repo}/contents/${file.path}`, {
      message: `${opts.title} — ${file.path}`,
      content: Buffer.from(file.content, "utf8").toString("base64"),
      branch: opts.branch,
      ...(sha ? { sha } : {}),
    }, fetchFn);
    if (put.status !== 200 && put.status !== 201) {
      throw new Error(`GitHub: cannot write ${file.path} (HTTP ${put.status})`);
    }
  }
  const pr = await githubApi(opts.token, opts.repo, "POST", `/repos/${opts.repo}/pulls`, {
    title: opts.title,
    head: opts.branch,
    base: baseBranch,
    body: opts.body,
  }, fetchFn);
  if (pr.status !== 201) throw new Error(`GitHub: cannot open PR (HTTP ${pr.status})`);
  return { status: "created", number: asNumber(pr.json.number), url: asString(pr.json.html_url) };
}

// ---------------------------------------------------------------- run

export type CatalogSyncOptions = {
  catalogDir?: string;
  fetchFn?: typeof fetch;
  githubToken?: string;
  githubRepo?: string;
  dryRun?: boolean;
  /** Limit the run to one upstream set id (EN id, e.g. "me7", or JA id, e.g. "ja-M7"). */
  onlySet?: string;
  now?: Date;
  log?: (line: string) => void;
};

function sampleCards(cards: CatalogCard[]): NewSetSummary["sampleCards"] {
  return cards.slice(0, 3).map((card) => ({ id: card.id, name: card.name, num: card.num }));
}

export async function runCatalogSync(opts: CatalogSyncOptions = {}): Promise<CatalogSyncResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const catalogDir = opts.catalogDir ?? path.join(process.cwd(), "data/catalog");
  const dryRun = opts.dryRun ?? false;
  const now = opts.now ?? new Date();
  const log = opts.log ?? ((line: string) => console.log(line));
  const structuredLog = (event: string, fields: Record<string, unknown>) =>
    log(JSON.stringify({ scope: "catalog-sync", event, ...fields }));
  const errors: string[] = [];
  const skipped: CatalogSyncResult["skipped"] = [];

  const local = loadLocalCatalogs(catalogDir);
  const enSetIds = new Set(local.en.sets.map((set) => set.id));
  const jaSetIds = new Set(local.jaMerged.sets.map((set) => set.id));
  const species = speciesMapFromEnCards(local.en.cards);
  const jaCtx: JaCardBuildContext = { species, curated: local.curated, enSetIds };

  // ---- upstream set lists
  let enSets: UpstreamEnSet[] = [];
  let jaSets: UpstreamJaSet[] = [];
  let jaCardsList: JaCardListEntry[] = [];
  try {
    const raw = await fetchJson(EN_SETS_URL, fetchFn);
    enSets = (Array.isArray(raw) ? raw : []).map(parseEnSet).filter((set): set is UpstreamEnSet => set !== null);
  } catch (error) {
    errors.push(`en sets list: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const raw = await fetchJson(JA_SETS_URL, fetchFn);
    jaSets = (Array.isArray(raw) ? raw : []).map(parseJaSet).filter((set): set is UpstreamJaSet => set !== null);
  } catch (error) {
    errors.push(`ja sets list: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const raw = await fetchJson(JA_CARDS_URL, fetchFn);
    jaCardsList = (Array.isArray(raw) ? raw : [])
      .map((entry) => {
        const record = asRecord(entry);
        return { id: asString(record.id), localId: asString(record.localId), name: asString(record.name) };
      })
      .filter((entry) => entry.id && entry.localId);
  } catch (error) {
    errors.push(`ja cards list: ${error instanceof Error ? error.message : String(error)}`);
  }
  const checked = enSets.length + jaSets.length;
  structuredLog("checked", { enSets: enSets.length, jaSets: jaSets.length, jaCards: jaCardsList.length });

  // ---- diff
  const onlySet = opts.onlySet?.trim();
  const newEnIds = diffNewSets(enSets.map((set) => set.id), enSetIds).filter((id) => !onlySet || id === onlySet);
  const newJaIds = diffNewSets(
    jaSets.map((set) => `ja-${set.id}`),
    jaSetIds,
  ).filter((id) => !onlySet || id === onlySet);
  const jaCardsBySet = new Map<string, number>();
  for (const entry of jaCardsList) {
    const setTid = entry.id.includes("-") ? entry.id.slice(0, entry.id.lastIndexOf("-")) : entry.id;
    const key = `ja-${setTid}`;
    jaCardsBySet.set(key, (jaCardsBySet.get(key) ?? 0) + 1);
  }
  const localJaCardCounts = new Map<string, number>();
  for (const card of local.jaMerged.cards) localJaCardCounts.set(card.set, (localJaCardCounts.get(card.set) ?? 0) + 1);
  const backfills = diffBackfillSets(
    jaCardsBySet,
    local.jaMerged.sets.map((set) => ({ id: set.id, cardCount: localJaCardCounts.get(set.id) ?? 0 })),
  ).filter((fill) => !onlySet || fill.setId === onlySet);

  // Oldest first so the pipeline catches up in release order; cap the run.
  const enById = new Map(enSets.map((set) => [set.id, set]));
  const jaById = new Map(jaSets.map((set) => [`ja-${set.id}`, set]));
  const newSetOrder = [...newEnIds.map((id) => ({ lang: "en" as const, id })), ...newJaIds.map((id) => ({ lang: "ja" as const, id }))]
    .sort((a, b) => {
      // EN list entries carry a release date; JA list entries do not
      // (the date only comes from the set detail), so undated sets sort
      // last.
      const aDate = a.lang === "en" ? (enById.get(a.id)?.releaseDate ?? "9999-99-99") : "9999-99-99";
      const bDate = b.lang === "en" ? (enById.get(b.id)?.releaseDate ?? "9999-99-99") : "9999-99-99";
      return aDate < bDate ? -1 : aDate > bDate ? 1 : 0;
    });
  const toIngest = newSetOrder.slice(0, MAX_SETS_PER_RUN);
  for (const extra of newSetOrder.slice(MAX_SETS_PER_RUN)) {
    skipped.push({ lang: extra.lang, id: extra.id, reason: `cap: max ${MAX_SETS_PER_RUN} sets per run` });
  }
  const toFill = backfills.slice(0, Math.max(0, MAX_SETS_PER_RUN - toIngest.length));
  for (const extra of backfills.slice(toFill.length)) {
    skipped.push({ lang: "ja", id: extra.setId, reason: `cap: max ${MAX_SETS_PER_RUN} sets per run` });
  }

  // ---- ingest each set
  const enIngested: { set: CatalogSet; aliases: { phrase: string; sets: string[] }[]; cards: CatalogCard[] }[] = [];
  const jaIngested: { set: CatalogSet | null; aliases: { phrase: string; sets: string[] }[]; cards: CatalogCard[] }[] = [];
  const newSets: NewSetSummary[] = [];
  const filledSets: NewSetSummary[] = [];
  let cardsAdded = 0;

  for (const target of toIngest) {
    if (target.lang === "en") {
      const set = enById.get(target.id);
      if (!set) continue;
      try {
        const rawCards = await fetchJson(EN_CARDS_URL(target.id), fetchFn);
        const rows = (Array.isArray(rawCards) ? rawCards : [])
          .map((card) => buildEnCardRow(card, target.id))
          .filter((card): card is CatalogCard => card !== null);
        const fresh = rows.filter((card) => !local.en.cards.some((existing) => existing.id === card.id));
        if (fresh.length === 0) {
          skipped.push({ lang: "en", id: target.id, reason: "upstream set has no fetchable cards" });
          continue;
        }
        const capped = fresh.slice(0, MAX_CARDS_PER_RUN - cardsAdded);
        if (capped.length < fresh.length) skipped.push({ lang: "en", id: target.id, reason: `cap: max ${MAX_CARDS_PER_RUN} cards per run` });
        const setRow = buildEnSetRow(set);
        enIngested.push({ set: setRow, aliases: enSetAliases(set), cards: capped });
        newSets.push({
          lang: "en", id: target.id, name: set.name, released: set.releaseDate,
          cards: capped.length, symbolMissing: !set.symbol, sampleCards: sampleCards(capped),
        });
        cardsAdded += capped.length;
        structuredLog("ingested", { lang: "en", id: target.id, name: set.name, cards: capped.length });
      } catch (error) {
        errors.push(`en ${target.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      const entry = jaById.get(target.id);
      if (!entry) continue;
      const tid = entry.id;
      const listEntries = jaCardsList.filter((card) => {
        const setTid = card.id.includes("-") ? card.id.slice(0, card.id.lastIndexOf("-")) : card.id;
        return setTid === tid;
      });
      if (listEntries.length === 0) {
        skipped.push({ lang: "ja", id: target.id, reason: "upstream set has no fetchable cards" });
        continue;
      }
      try {
        const detail = await fetchJson(JA_SET_URL(tid), fetchFn);
        const details = await mapWithConcurrency(listEntries, JA_DETAIL_CONCURRENCY, async (cardEntry) => {
          try {
            return await fetchJson(JA_CARD_URL(cardEntry.id), fetchFn);
          } catch {
            return {};
          }
        });
        const rows = listEntries
          .map((cardEntry, index) => buildJaCardRow(cardEntry, details[index], jaCtx))
          .filter((card): card is CatalogCard => card !== null);
        const existingIds = new Set(local.jaMerged.cards.map((card) => card.id));
        const fresh = rows.filter((card) => !existingIds.has(card.id));
        if (fresh.length === 0) {
          skipped.push({ lang: "ja", id: target.id, reason: "all upstream cards already in catalog" });
          continue;
        }
        const capped = fresh.slice(0, MAX_CARDS_PER_RUN - cardsAdded);
        if (capped.length < fresh.length) skipped.push({ lang: "ja", id: target.id, reason: `cap: max ${MAX_CARDS_PER_RUN} cards per run` });
        const setRow = buildJaSetRow(entry, detail, local.curated);
        const aliases = jaSetAliasPhrases(entry, jaCtx).map((phrase) => ({ phrase, sets: [setRow.id] }));
        jaIngested.push({ set: setRow, aliases, cards: capped });
        newSets.push({
          lang: "ja", id: target.id, name: entry.name, released: setRow.released,
          cards: capped.length, symbolMissing: !setRow.symbol, sampleCards: sampleCards(capped),
        });
        cardsAdded += capped.length;
        structuredLog("ingested", { lang: "ja", id: target.id, name: entry.name, cards: capped.length });
      } catch (error) {
        errors.push(`ja ${target.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  for (const fill of toFill) {
    const entry = jaById.get(fill.setId);
    if (!entry) continue;
    const tid = entry.id;
    const listEntries = jaCardsList.filter((card) => {
      const setTid = card.id.includes("-") ? card.id.slice(0, card.id.lastIndexOf("-")) : card.id;
      return setTid === tid;
    });
    try {
      const details = await mapWithConcurrency(listEntries, JA_DETAIL_CONCURRENCY, async (cardEntry) => {
        try {
          return await fetchJson(JA_CARD_URL(cardEntry.id), fetchFn);
        } catch {
          return {};
        }
      });
      const rows = listEntries
        .map((cardEntry, index) => buildJaCardRow(cardEntry, details[index], jaCtx))
        .filter((card): card is CatalogCard => card !== null);
      const existingIds = new Set(local.jaMerged.cards.map((card) => card.id));
      const fresh = rows.filter((card) => !existingIds.has(card.id));
      if (fresh.length === 0) continue;
      const capped = fresh.slice(0, MAX_CARDS_PER_RUN - cardsAdded);
      if (capped.length < fresh.length) skipped.push({ lang: "ja", id: fill.setId, reason: `cap: max ${MAX_CARDS_PER_RUN} cards per run` });
      jaIngested.push({ set: null, aliases: [], cards: capped });
      filledSets.push({
        lang: "ja", id: fill.setId, name: entry.name, released: "",
        cards: capped.length, symbolMissing: false, sampleCards: sampleCards(capped),
      });
      cardsAdded += capped.length;
      structuredLog("ingested", { lang: "ja", id: fill.setId, name: entry.name, cards: capped.length, backfill: true });
    } catch (error) {
      errors.push(`ja ${fill.setId} backfill: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (newSets.length === 0 && filledSets.length === 0) {
    structuredLog("done", { checked, newSets: 0, cardsAdded: 0, pr: "none" });
    return { ok: errors.length === 0, checked, newSets, filledSets, skipped, cardsAdded: 0, pr: "none", dryRun, errors };
  }

  // ---- build updated files (in memory only — the cron cannot write the bundle)
  const files: GitHubFileUpdate[] = [];
  if (enIngested.length > 0) {
    const updated = applyEnIngest(local.en, enIngested);
    const content = JSON.stringify(updated.file);
    if (content !== local.enRaw) files.push({ path: "data/catalog/pokemon.json", content });
  }
  if (jaIngested.length > 0) {
    const updated = applyJaIngest(local.jaMerged, jaIngested);
    const shards = shardJaCatalog(updated.payload);
    const currentByName = new Map(local.jaChunks.map((chunk) => [chunk.name, chunk.raw]));
    for (const shard of shards) {
      if (currentByName.get(shard.name) !== shard.content) {
        files.push({ path: `data/catalog/${shard.name}`, content: shard.content });
      }
    }
    // Note: re-sharding only ever grows the chunk count (cards are only
    // appended), so no stale chunk file can appear here.
  }

  if (dryRun) {
    structuredLog("done", { checked, newSets: newSets.length, cardsAdded, pr: "dry-run" });
    return { ok: errors.length === 0, checked, newSets, filledSets, skipped, cardsAdded, pr: "dry-run", dryRun, errors };
  }

  const token = opts.githubToken ?? process.env.GITHUB_CATALOG_TOKEN?.trim();
  if (!token) {
    structuredLog("done", { checked, newSets: newSets.length, cardsAdded, pr: "not-configured" });
    return { ok: errors.length === 0, checked, newSets, filledSets, skipped, cardsAdded, pr: "not-configured", dryRun, errors };
  }

  if (files.length === 0) {
    errors.push("ingest built no file changes — nothing to open a PR with");
    structuredLog("done", { checked, newSets: newSets.length, cardsAdded, pr: "none" });
    return { ok: false, checked, newSets, filledSets, skipped, cardsAdded, pr: "none", dryRun, errors };
  }

  const allSets = [...newSets, ...filledSets];
  const branch = `catalog-sync/${allSets[0].id}-${now.toISOString().slice(0, 10)}`;
  const title =
    allSets.length === 1
      ? `catalog: add ${allSets[0].name} (${allSets[0].id})`
      : `catalog: add ${allSets.length} new sets (${allSets.map((set) => set.id).join(", ")})`;
  const bodyLines = [
    "Auto-indexed by the daily catalog-sync cron (`/api/cron/catalog-sync`).",
    "",
    ...allSets.map(
      (set) =>
        `- **${set.name}** (\`${set.id}\`, ${set.lang === "en" ? "English" : "Japanese"}) — ${set.cards} cards${set.released ? `, released ${set.released}` : ""}${set.symbolMissing ? " — no set logo/symbol upstream, symbol left blank" : ""}`,
    ),
    "",
    `Run: ${now.toISOString()} — ${cardsAdded} card${cardsAdded === 1 ? "" : "s"} added across ${allSets.length} set${allSets.length === 1 ? "" : "s"}.`,
    "Merge to land the cards in the next deploy; they then resolve by name/set/number with no further work.",
  ];
  const pr = await openCatalogPr({
    token,
    repo: (opts.githubRepo ?? process.env.GITHUB_CATALOG_REPO?.trim()) || DEFAULT_GITHUB_REPO,
    branch,
    files,
    title,
    body: bodyLines.join("\n"),
    fetchFn,
  });
  structuredLog("done", { checked, newSets: newSets.length, cardsAdded, pr: pr.status, prNumber: pr.number });
  return { ok: errors.length === 0, checked, newSets, filledSets, skipped, cardsAdded, pr, dryRun, errors };
}
