import { applyBaseEditions, baseEditionRows, printedNumber, type BaseEditionRow } from "./base-editions";
import { getCatalog } from "./catalog";
import { withFinishFlags } from "./facts";
import { editionOf, finishOf, reverseStamp, variantLabel, withoutGenericEditions } from "./format";
import { recordSnapshots } from "./history";
import type { CardmarketQuote, EuroSales, GradedQuote, PriceQuote, TrendPoint, VariantQuote } from "./types";

type CacheEntry = { at: number; quote: PriceQuote | null };
const cache = new Map<string, CacheEntry>();
const TTL_MS = 15 * 60 * 1000;
const MISS_TTL_MS = 20 * 1000;

const GRADED_COMPANIES = new Set(["PSA", "BGS", "CGC", "SGC", "TAG"]);

function amount(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(number) || number <= 0) return null;
  return number;
}

function signed(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function chunk<T>(items: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += size) groups.push(items.slice(index, index + size));
  return groups;
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
      if (response.ok) return await response.json();
    } catch {
      // The public price feed blips. One more try, then the card keeps its links.
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}

function trendsFrom(source: unknown): TrendPoint[] {
  const trends = record(source);
  if (!trends) return [];
  const points: TrendPoint[] = [];
  for (const days of [1, 7, 14, 30, 90, 180]) {
    const point = record(trends[`days_${days}`] ?? trends[`days${days}`]);
    if (!point) continue;
    points.push({
      days,
      change: signed(point.price_change ?? point.priceChange),
      percent: typeof (point.percent_change ?? point.percentChange) === "number" ? ((point.percent_change ?? point.percentChange) as number) : null,
    });
  }
  return points;
}

function fromPokemon(card: Record<string, unknown>): PriceQuote | null {
  const tcg = record(card.tcgplayer);
  const market = record(card.cardmarket);
  const prices = record(tcg?.prices);
  const variants: VariantQuote[] = [];
  if (prices) {
    for (const [key, value] of Object.entries(prices)) {
      const quote = record(value);
      if (!quote) continue;
      variants.push({
        key,
        label: variantLabel(key),
        market: amount(quote.market),
        low: amount(quote.low),
        mid: amount(quote.mid),
        high: amount(quote.high),
        currency: "USD",
      });
    }
  }
  const euro = record(market?.prices);
  const cardmarket: CardmarketQuote | null = euro
    ? {
        trend: amount(euro.trendPrice),
        avg1: null,
        avg7: amount(euro.avg7),
        avg30: amount(euro.avg30),
        low: amount(euro.lowPrice),
        currency: "EUR",
        updatedAt: text(market?.updatedAt),
        url: text(market?.url),
        holo: null,
      }
    : null;
  const printed = withoutGenericEditions(variants);
  if (printed.length === 0 && !cardmarket) return null;
  return {
    source: "pokemon-tcg",
    updatedAt: text(tcg?.updatedAt),
    productUrl: text(tcg?.url),
    variants: printed,
    cardmarket,
    graded: [],
    trends: [],
  };
}

function fromScrydex(card: Record<string, unknown>): PriceQuote | null {
  const variantsIn = Array.isArray(card.variants) ? card.variants : [];
  const variants: VariantQuote[] = [];
  const graded: GradedQuote[] = [];
  let trends: TrendPoint[] = [];
  for (const entry of variantsIn) {
    const variant = record(entry);
    if (!variant) continue;
    const name = text(variant.name) ?? "raw";
    const prices = Array.isArray(variant.prices) ? variant.prices : [];
    const raw = prices
      .map((price) => record(price))
      .filter((price): price is Record<string, unknown> => Boolean(price))
      .filter((price) => (text(price.type) ?? "raw") === "raw");
    const nearMint = raw.find((price) => (text(price.condition) ?? "NM") === "NM") ?? raw[0];
    if (nearMint) {
      variants.push({
        key: name,
        label: variantLabel(name),
        market: amount(nearMint.market),
        low: amount(nearMint.low),
        mid: amount(nearMint.mid),
        high: amount(nearMint.high),
        currency: text(nearMint.currency) ?? "USD",
      });
      if (trends.length === 0) trends = trendsFrom(nearMint.trends);
    }
    for (const price of prices) {
      const row = record(price);
      if (!row || text(row.type) !== "graded") continue;
      const company = (text(row.company) ?? "").toUpperCase();
      if (!GRADED_COMPANIES.has(company)) continue;
      const grade = text(row.grade);
      if (!grade || !["10", "9.5", "9", "8"].includes(grade)) continue;
      graded.push({
        company,
        grade,
        market: amount(row.market),
        low: amount(row.low),
        high: amount(row.high),
        currency: text(row.currency) ?? "USD",
      });
    }
  }
  graded.sort((a, b) => {
    const company = ["PSA", "BGS", "CGC", "SGC", "TAG"].indexOf(a.company) - ["PSA", "BGS", "CGC", "SGC", "TAG"].indexOf(b.company);
    if (company !== 0) return company;
    return Number(b.grade) - Number(a.grade);
  });
  const printed = withoutGenericEditions(variants);
  if (printed.length === 0 && graded.length === 0) return null;
  return {
    source: "scrydex",
    updatedAt: null,
    productUrl: null,
    variants: printed,
    cardmarket: null,
    graded: graded.slice(0, 40),
    trends,
  };
}

function euroSales(source: Record<string, unknown>, suffix: "" | "-holo"): EuroSales {
  const read = (name: string) => amount(source[suffix ? `${name}${suffix}` : name]);
  return { trend: read("trend"), avg1: read("avg1"), avg7: read("avg7"), avg30: read("avg30"), low: read("low") };
}

function hasSale(sales: EuroSales): boolean {
  return sales.trend != null || sales.avg1 != null || sales.avg7 != null || sales.avg30 != null || sales.low != null;
}

function collectorKey(number: string, printed: number): string | null {
  const bare = /^0*(\d+)$/.exec(number);
  if (!bare || printed <= 0) return null;
  return `${Number(bare[1])}/${printed}`;
}

function productNumberKey(value: string | undefined): string | null {
  const match = /(\d+)\s*\/\s*(\d+)/.exec(value ?? "");
  if (!match) return null;
  return `${Number(match[1])}/${Number(match[2])}`;
}

function tcgplayerImage(productId: number): string {
  return `https://tcgplayer-cdn.tcgplayer.com/product/${productId}_200w.jpg`;
}

function normalizeProductName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Same Pokémon, not a different card that happens to share a holo
// pattern: the TCGplayer product name must be this card's own name,
// optionally with a trailing finish marker ("Dragonite (Holofoil)").
// The old substring check let "Dark Dragonite", "Espeon ex" and
// "Dragonite V" match a search for "Dragonite" / "Espeon" — different
// cards, so they never match here. The number and set checks below
// still apply on top.
function samePokemonName(productName: string, cardName: string): boolean {
  const product = normalizeProductName(productName);
  const card = normalizeProductName(cardName);
  if (!product || !card) return false;
  if (product === card) return true;
  const stripped = product.replace(/[\s-]+(?:\(?\s*(?:holo|holofoil|foil)\s*\)?)$/, "").trim();
  return stripped === card;
}

// Exported for tests.
export async function holoSibling(cardId: string): Promise<VariantQuote | null> {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === cardId);
  const set = card ? catalog.sets.get(card.set) : undefined;
  if (!card || !set) return null;
  const wanted = collectorKey(card.num, set.printed);
  if (!wanted) return null;
  // Japanese cards are named in English on TCGplayer, and live in the
  // "Pokemon Japan" line — the catalog's Japanese name/set never match
  // there. Use the English alias on both, and try the card's own line
  // first (same order as tcgplayerListingsFor).
  const name = card.alias ?? card.name;
  const setDisplayName = set.alias ?? set.name;
  const lines = card.lang === "ja" ? ["pokemon-japan", "pokemon"] : ["pokemon", "pokemon-japan"];
  for (const line of lines) {
    const sibling = await holoSiblingInLine(name, setDisplayName, wanted, line);
    if (sibling) return sibling;
  }
  return null;
}

async function holoSiblingInLine(name: string, setDisplayName: string, wanted: string, line: string): Promise<VariantQuote | null> {
  const payload = await fetchJson(
    // Name plus set only — never the "9/165" fraction: TCGplayer's search
    // returns zero rows for a query containing it (verified live for
    // "Dragonite 9/165"). The number is checked client-side below.
    `https://mp-search-api.tcgplayer.com/v1/search/request?q=${encodeURIComponent(`${name} ${setDisplayName}`)}&isList=false`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        algorithm: "sales_synonym_v2",
        from: 0,
        size: 12,
        filters: { term: { productLineName: [line] }, match: {} },
        listingSearch: { filters: { term: {}, range: {}, match: {} } },
        context: { cart: {}, shippingCountry: "US" },
        settings: { useFuzzySearch: true },
        sort: {},
      }),
    },
  );
  const results = record(payload)?.results;
  const rows = Array.isArray(results) && record(results[0]) && Array.isArray(record(results[0])?.results) ? (record(results[0])?.results as unknown[]) : [];
  const setName = setDisplayName.toLowerCase();
  const hits = rows.flatMap((row) => {
    const product = record(row);
    if (!product) return [];
    const productId = typeof product.productId === "number" ? product.productId : null;
    const productName = text(product.productName) ?? "";
    const listedSet = text(product.setName)?.toLowerCase() ?? "";
    const number = productNumberKey(text(record(product.customAttributes)?.number) ?? undefined);
    if (!productId || product.foilOnly !== true || !samePokemonName(productName, name) || number !== wanted) return [];
    if (listedSet !== setName && listedSet !== "deck exclusives") return [];
    return [productId];
  });
  for (const productId of hits) {
    const points = await fetchJson(`https://mpapi.tcgplayer.com/v2/product/${productId}/pricepoints`);
    const foil = (Array.isArray(points) ? points : []).find((entry) => record(entry)?.printingType === "Foil");
    const market = amount(record(foil)?.marketPrice);
    if (market == null) continue;
    return {
      key: "holofoil",
      label: variantLabel("holofoil"),
      market,
      low: amount(record(foil)?.lowPrice),
      mid: amount(record(foil)?.listedMedianPrice),
      high: null,
      currency: "USD",
      productUrl: `https://www.tcgplayer.com/product/${productId}`,
      image: tcgplayerImage(productId),
    };
  }
  return null;
}

const TCGPLAYER_SEARCH_URL = "https://mp-search-api.tcgplayer.com/v1/search/request";

// TCGplayer's own printing names, as the search API returns them in
// listing.printing, mapped to the variant keys the feed and the printing
// picker already use.
const TCGPLAYER_PRINTING_KEY: Record<string, string> = {
  Normal: "normal",
  Holofoil: "holofoil",
  "Reverse Holofoil": "reverseHolofoil",
  "1st Edition": "1stEdition",
  "1st Edition Holofoil": "1stEditionHolofoil",
  Unlimited: "unlimited",
  "Unlimited Holofoil": "unlimitedHolofoil",
};

async function tcgplayerSearchRows(query: string, productLine: string): Promise<Record<string, unknown>[]> {
  const payload = await fetchJson(`${TCGPLAYER_SEARCH_URL}?q=${encodeURIComponent(query)}&isList=false`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      algorithm: "sales_synonym_v2",
      from: 0,
      size: 12,
      filters: { term: { productLineName: [productLine] }, match: {} },
      listingSearch: { filters: { term: {}, range: {}, match: {} } },
      context: { cart: {}, shippingCountry: "US" },
      settings: { useFuzzySearch: true },
      // Relevance order: the exact product ranks first, and the number
      // match below is the precision layer. Sorting by price instead
      // buries expensive products past the first page.
      sort: {},
    }),
  });
  const results = record(payload)?.results;
  const rows = Array.isArray(results) && record(results[0]) && Array.isArray(record(results[0])?.results) ? (record(results[0])?.results as unknown[]) : [];
  return rows.map((row) => record(row)).filter((row): row is Record<string, unknown> => Boolean(row));
}

// A TCGplayer product for this card: the English name must match and the
// collector number must match when both sides know it. The number is the
// precision layer — the same name in another set, or a different number in
// this set, is a different product.
function tcgplayerProductRow(name: string, wanted: string | null, rows: Record<string, unknown>[]): Record<string, unknown> | null {
  const lower = name.toLowerCase();
  for (const row of rows) {
    const productName = text(row.productName)?.toLowerCase() ?? "";
    if (!productName.includes(lower)) continue;
    const number = productNumberKey(text(record(row.customAttributes)?.number) ?? undefined);
    if (wanted && number !== wanted) continue;
    return row;
  }
  return null;
}

// Last resort for cards the price feeds never priced: TCGplayer's own
// search has the product and its live listings, even when no market price
// exists for it (Karen's Umbreon: 2 listings from $2,000, market price
// unavailable). The quote carries the lowest listing per printing, labelled
// as a lowest listing — never as a market price. A product found with no
// listing detail still returns a quote with no variants, so the feed links
// to the product page instead of a search.
async function tcgplayerListingsFor(cardId: string): Promise<PriceQuote | null> {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === cardId);
  const set = card ? catalog.sets.get(card.set) : undefined;
  if (!card || !set) return null;
  const name = card.alias ?? card.name;
  const wanted = collectorKey(card.num, set.printed);
  // Name plus set only — never the "091/141" fraction: TCGplayer's search
  // returns zero rows for a query containing it (verified live for both
  // "Karen's Umbreon 091/141" and "Dragonite 9/165"). The number is
  // checked client-side against the product instead.
  const query = `${name} ${set.alias ?? set.name}`.replace(/\s+/g, " ").trim();
  // Japanese cards live in TCGplayer's "Pokemon Japan" line, not
  // "pokemon": the pokemon line returns zero rows for them. Try the
  // card's own line first, then the other line.
  const lines = card.lang === "ja" ? ["pokemon-japan", "pokemon"] : ["pokemon", "pokemon-japan"];
  let product: Record<string, unknown> | null = null;
  for (const line of lines) {
    const rows = await tcgplayerSearchRows(query, line);
    product = tcgplayerProductRow(name, wanted, rows);
    if (product) break;
  }
  if (!product) return null;
  const productId = typeof product.productId === "number" ? product.productId : null;
  if (!productId) return null;
  const productUrl = `https://www.tcgplayer.com/product/${productId}`;
  const totalListings = amount(product.totalListings);
  const listings = (Array.isArray(product.listings) ? product.listings : [])
    .map((entry) => record(entry))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry));
  const byPrinting = new Map<string, { price: number; condition: string | null }[]>();
  for (const entry of listings) {
    const price = amount(entry.price);
    if (price == null) continue;
    const key = TCGPLAYER_PRINTING_KEY[text(entry.printing) ?? ""] ?? "normal";
    const group = byPrinting.get(key) ?? [];
    group.push({ price, condition: text(entry.condition) });
    byPrinting.set(key, group);
  }
  const variants: VariantQuote[] = [];
  for (const [key, group] of byPrinting) {
    const cheapest = group.reduce((best, next) => (next.price < best.price ? next : best));
    variants.push({
      key,
      label: variantLabel(key),
      market: null,
      low: cheapest.price,
      mid: null,
      high: null,
      currency: "USD",
      productUrl,
      // The product total when this is the only printing (the number
      // TCGplayer itself shows); per-printing counts otherwise.
      listings: totalListings != null && byPrinting.size === 1 ? totalListings : group.length,
      lowCondition: cheapest.condition,
    });
  }
  return {
    source: "tcgplayer",
    updatedAt: null,
    productUrl,
    variants,
    cardmarket: null,
    graded: [],
    trends: [],
  };
}

async function fromTcgplayerListings(ids: string[]): Promise<Map<string, PriceQuote | null>> {
  const found = new Map<string, PriceQuote | null>();
  await Promise.all(
    ids.map(async (id) => {
      try {
        found.set(id, await tcgplayerListingsFor(id));
      } catch {
        found.set(id, null);
      }
    }),
  );
  return found;
}

function catalogHolo(cardId: string): { id: string; image: string } | null {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === cardId);
  if (!card || /holo/i.test(card.rarity)) return null;
  const name = card.name.toLowerCase();
  const siblings = catalog.cards.filter(
    (other) => other.id !== card.id && other.set === card.set && other.name.toLowerCase() === name && /holo/i.test(other.rarity) && !/reverse/i.test(other.rarity),
  );
  const sibling = siblings.find((other) => /^h/i.test(other.num));
  if (!sibling) return null;
  return { id: sibling.id, image: sibling.large || sibling.small };
}

async function catalogHoloVariant(cardId: string): Promise<VariantQuote | null> {
  const sibling = catalogHolo(cardId);
  if (!sibling) return null;
  const payload = await fetchJson(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(sibling.id)}`);
  const card = record(payload);
  const quote = card ? fromTcgdex(card) : null;
  const priced = quote?.variants.find((variant) => variant.market != null && /holo/i.test(variant.key) && !/reverse/i.test(variant.key)) ?? quote?.variants.find((variant) => variant.market != null) ?? null;
  return {
    key: "holofoil",
    label: variantLabel("holofoil"),
    market: priced?.market ?? null,
    low: priced?.low ?? null,
    mid: priced?.mid ?? null,
    high: priced?.high ?? null,
    currency: "USD",
    productUrl: priced?.productUrl ?? quote?.productUrl ?? null,
    image: sibling.image,
  };
}

// Expedition (ecard1) verified Dec 25, 2026 from fetchtcg.com card
// images: Clefable 41/165 RH and Dragonite 9/165 + 43/165 RH all live at
// card-images.fetchtcg.com/poke/173/large/poke_expbasset-{n}:165_{code}_standard_rev-holo.png
// (code R for Rare, HR for Holo Rare — see scanRarity).
const ECARD_SCANS: Record<string, { folder: string; slug: string }> = {
  ecard1: { folder: "173", slug: "expbasset" },
  ecard3: { folder: "171", slug: "skyri" },
};
const reverseScans = new Map<string, string | null>();

function scanRarity(rarity: string): string | null {
  const value = rarity.toLowerCase();
  // Holo Rare has its own code (HR) — it is not the Rare code. Checked
  // first: "holo rare" contains "rare" but is a different print.
  if (value.includes("holo") && value.includes("rare")) return "HR";
  if (value.includes("uncommon")) return "UC";
  if (value.includes("common")) return "C";
  if (value === "rare") return "R";
  return null;
}

function bareNumber(number: string): string | null {
  const match = /^0*(\d+)$/.exec(number);
  return match ? String(Number(match[1])) : null;
}

async function imageExists(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      headers: { accept: "image/png,image/jpeg", "user-agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8_000),
    });
    return response.ok && (response.headers.get("content-type") ?? "").startsWith("image/");
  } catch {
    return false;
  }
}

async function ecardReverseScan(setId: string, number: string, rarity: string, printed: number): Promise<string | null> {
  const known = ECARD_SCANS[setId];
  const num = bareNumber(number);
  const code = scanRarity(rarity);
  if (!known || !num || !code || printed <= 0) return null;
  const key = `${setId}:${num}:${code}`;
  if (reverseScans.has(key)) return reverseScans.get(key) ?? null;
  const url = `https://card-images.fetchtcg.com/poke/${known.folder}/large/poke_${known.slug}-${num}:${printed}_${code}_standard_rev-holo.png`;
  const found = (await imageExists(url)) ? url : null;
  reverseScans.set(key, found);
  return found;
}

async function assignFinishImages(ids: string[], source: Map<string, PriceQuote | null>): Promise<void> {
  const catalog = getCatalog();
  await Promise.all(
    ids.map(async (id) => {
      const quote = source.get(id);
      const card = catalog.cards.find((entry) => entry.id === id);
      const set = card ? catalog.sets.get(card.set) : undefined;
      if (!quote || !card || !set) return;
      for (const variant of quote.variants) {
        if (variant.image) continue;
        const finish = finishOf(variant.key);
        if (finish === "holo") variant.image = card.large || card.small || null;
        if (finish === "normal") variant.image = card.small || card.large || null;
      }
      const holo = quote.variants.find((variant) => finishOf(variant.key) === "holo" && variant.image);
      const holoImage = holo?.image || (/holo/i.test(card.rarity) ? card.large || card.small : "");
      const reverse = quote.variants.find((variant) => finishOf(variant.key) === "reverse");
      if (!reverse || reverse.image) return;
      if (reverseStamp(card.set)) {
        // The reverse keeps the regular artwork; the foil is around it. The
        // catalog scan is that artwork, and the set logo is drawn on top.
        reverse.image = card.large || card.small || holoImage || null;
        return;
      }
      if (!card.set.startsWith("ecard")) return;
      const scanned = await ecardReverseScan(card.set, card.num, card.rarity, set.printed);
      reverse.image = scanned || holoImage || null;
    }),
  );
}

async function attachHoloSiblings(ids: string[], source: Map<string, PriceQuote | null>): Promise<void> {
  const needing = ids.filter((id) => {
    const quote = source.get(id);
    return quote && !quote.variants.some((variant) => (variant.key === "holofoil" || variant.key === "unlimitedHolofoil") && variant.market != null);
  });
  for (const group of chunk(needing, 4)) {
    await Promise.all(
      group.map(async (id) => {
        const quote = source.get(id);
        if (!quote) return;
        try {
          const sibling = (await holoSibling(id)) ?? (await catalogHoloVariant(id));
          if (sibling) {
            const index = quote.variants.findIndex((variant) => variant.key === sibling.key);
            if (index >= 0) quote.variants[index] = sibling;
            else quote.variants.push(sibling);
          }
        } catch {
          /* a missing holo sibling leaves the finishes TCGdex already listed */
        }
      }),
    );
  }
}

function printingKey(raw: string): string {
  return raw.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

// Exported for tests: the TCGdex ingest gate decides whether a card
// keeps its Cardmarket figures at all.
export function fromTcgdex(card: Record<string, unknown>): PriceQuote | null {
  const pricing = record(card.pricing);
  const tcg = record(pricing?.tcgplayer);
  const market = record(pricing?.cardmarket);
  const variants: VariantQuote[] = [];
  let productUrl: string | null = null;
  if (tcg) {
    for (const [key, value] of Object.entries(tcg)) {
      if (key === "unit" || key === "updated") continue;
      const quote = record(value);
      if (!quote) continue;
      const productId = typeof quote.productId === "number" ? quote.productId : null;
      if (!productUrl && productId) productUrl = `https://www.tcgplayer.com/product/${productId}`;
      variants.push({
        key: printingKey(key),
        label: variantLabel(printingKey(key)),
        market: amount(quote.marketPrice),
        low: amount(quote.lowPrice),
        mid: amount(quote.midPrice),
        high: amount(quote.highPrice),
        currency: "USD",
        productUrl: productId ? `https://www.tcgplayer.com/product/${productId}` : null,
      });
    }
  }
  const flags = record(card.variants);
  const sharedUrl = variants.find((entry) => entry.productUrl)?.productUrl ?? productUrl;
  const flagged = withFinishFlags(
    variants,
    flags
      ? {
          normal: flags.normal === true,
          holo: flags.holo === true,
          reverse: flags.reverse === true,
        }
      : null,
    sharedUrl,
  );
  variants.splice(0, variants.length, ...flagged);
  const plain = market ? euroSales(market, "") : null;
  const holo = market ? euroSales(market, "-holo") : null;
  // Cardmarket prices a product as normal vs reverse holo: its plain
  // fields are the base finish, and its "-holo" fields are the REVERSE
  // holo prices. A card whose Cardmarket data exists ONLY in the "-holo"
  // fields still has real reverse-holo figures — keep the quote when
  // EITHER series has data. (The old gate required the plain fields, so
  // a reverse-only card got cardmarket: null and showed nothing on its
  // reverse-holo page — same inversion family as the saleAverages fix
  // in PR #81, one layer up in the ingest path.)
  const cardmarket: CardmarketQuote | null =
    plain && holo && (hasSale(plain) || hasSale(holo))
      ? {
          ...plain,
          currency: "EUR",
          updatedAt: text(market?.updated),
          url: null,
          holo: hasSale(holo) ? holo : null,
        }
      : null;
  const printed = withoutGenericEditions(variants);
  if (printed.length === 0 && !cardmarket) return null;
  return {
    source: "tcgdex",
    updatedAt: text(tcg?.updated) ?? text(market?.updated),
    productUrl,
    variants: printed,
    cardmarket,
    graded: [],
    trends: [],
  };
}

let setIds: Promise<Map<string, string>> | null = null;

function tcgdexSetIds(): Promise<Map<string, string>> {
  if (!setIds) {
    setIds = (async () => {
      const payload = await fetchJson("https://api.tcgdex.net/v2/en/sets");
      const byName = new Map<string, string>();
      for (const entry of Array.isArray(payload) ? payload : []) {
        const row = record(entry);
        const name = text(row?.name)?.toLowerCase();
        const id = text(row?.id);
        if (name && id && !byName.has(name)) byName.set(name, id);
      }
      const map = new Map<string, string>();
      for (const set of getCatalog().sets.values()) {
        const id = byName.get(set.name.toLowerCase());
        if (id) map.set(set.id, id);
      }
      return map;
    })().catch((error: unknown) => {
      setIds = null;
      throw error;
    });
  }
  return setIds;
}

function tcgdexCandidates(cardId: string, sets: Map<string, string>): string[] {
  const card = getCatalog().cards.find((entry) => entry.id === cardId);
  if (!card) return [cardId];
  const setId = sets.get(card.set) ?? card.set;
  const stripped = card.num.replace(/^0+(?=\d)/, "");
  const padded = /^\d+$/.test(stripped) ? stripped.padStart(3, "0") : card.num;
  return [...new Set([`${setId}-${padded}`, `${setId}-${card.num}`, `${setId}-${stripped}`, card.id])];
}

async function readTcgdex(id: string): Promise<PriceQuote | null> {
  const payload = await fetchJson(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(id)}`);
  const card = record(payload);
  return card ? fromTcgdex(card) : null;
}

async function fromTcgdexApi(ids: string[]): Promise<Map<string, PriceQuote | null>> {
  const found = new Map<string, PriceQuote | null>();
  let sets = new Map<string, string>();
  try {
    sets = await tcgdexSetIds();
  } catch {
    sets = new Map();
  }
  let cursor = 0;
  async function worker() {
    while (cursor < ids.length) {
      const id = ids[cursor];
      cursor += 1;
      if (!id) return;
      let quote: PriceQuote | null = null;
      for (const candidate of tcgdexCandidates(id, sets)) {
        quote = await readTcgdex(candidate);
        if (quote) break;
      }
      found.set(id, quote);
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, ids.length) }, () => worker()));
  return found;
}

function cardsFrom(payload: unknown): Record<string, unknown>[] {
  const root = record(payload);
  const data = root?.data ?? payload;
  if (Array.isArray(data)) return data.map((entry) => record(entry)).filter((entry): entry is Record<string, unknown> => Boolean(entry));
  const one = record(data);
  return one ? [one] : [];
}

async function fromPokemonApi(ids: string[]): Promise<Map<string, PriceQuote | null>> {
  const found = new Map<string, PriceQuote | null>();
  const headers: HeadersInit = {};
  if (process.env.POKEMON_TCG_API_KEY) headers["X-Api-Key"] = process.env.POKEMON_TCG_API_KEY;
  for (const group of chunk(ids, 20)) {
    const query = group.map((id) => `id:${id}`).join(" OR ");
    const payload = await fetchJson(`https://api.pokemontcg.io/v2/cards?pageSize=250&q=${encodeURIComponent(query)}`, { headers });
    for (const card of cardsFrom(payload)) {
      const id = text(card.id);
      if (!id) continue;
      found.set(id, fromPokemon(card));
    }
  }
  return found;
}

async function fromScrydexApi(ids: string[]): Promise<Map<string, PriceQuote | null> | null> {
  const key = process.env.SCRYDEX_API_KEY;
  const team = process.env.SCRYDEX_TEAM_ID;
  if (!key || !team) return null;
  const found = new Map<string, PriceQuote | null>();
  const headers = { "X-Api-Key": key, "X-Team-ID": team };
  for (const group of chunk(ids, 20)) {
    const query = group.map((id) => `id:${id}`).join(" OR ");
    const payload = await fetchJson(
      `https://api.scrydex.com/pokemon/v1/en/cards?include=prices&page_size=100&q=${encodeURIComponent(query)}`,
      { headers },
    );
    if (!payload) return null;
    for (const card of cardsFrom(payload)) {
      const id = text(card.id);
      if (!id) continue;
      found.set(id, fromScrydex(card));
    }
  }
  return found;
}

let baseEditionTable: Promise<Map<string, BaseEditionRow[]>> | null = null;

function readList(payload: unknown): Record<string, unknown>[] {
  const root = record(payload);
  const rows = root?.results ?? root?.data;
  return Array.isArray(rows) ? rows.map((entry) => record(entry)).filter((entry): entry is Record<string, unknown> => Boolean(entry)) : [];
}

async function loadBaseEditionTable(): Promise<Map<string, BaseEditionRow[]>> {
  const headers = { accept: "application/json", "user-agent": "charsi/1.0 (pokemon collector desk)" };
  const groups = [
    { id: 604, kind: "base" as const },
    { id: 1663, kind: "shadowless" as const },
  ];
  const table = new Map<string, BaseEditionRow[]>();
  for (const group of groups) {
    const [products, prices] = await Promise.all([
      fetchJson(`https://tcgcsv.com/tcgplayer/3/${group.id}/products`, { headers }),
      fetchJson(`https://tcgcsv.com/tcgplayer/3/${group.id}/prices`, { headers }),
    ]);
    const parsedProducts = readList(products).flatMap((row) => {
      const productId = typeof row.productId === "number" ? row.productId : 0;
      const name = text(row.name) ?? "";
      const extended = Array.isArray(row.extendedData) ? row.extendedData : [];
      const numberField = extended.map((entry) => record(entry)).find((entry) => text(entry?.name) === "Number");
      const number = text(numberField?.value);
      return productId && name ? [{ productId, name, number }] : [];
    });
    for (const row of baseEditionRows(
      parsedProducts,
      readList(prices).map((row) => ({
        productId: typeof row.productId === "number" ? row.productId : 0,
        subTypeName: text(row.subTypeName) ?? "",
        lowPrice: row.lowPrice,
        midPrice: row.midPrice,
        highPrice: row.highPrice,
        marketPrice: row.marketPrice,
      })),
      group.kind,
    )) {
      const key = `${row.number}|${row.name.toLowerCase()}`;
      const list = table.get(key) ?? [];
      list.push(row);
      table.set(key, list);
    }
  }
  return table;
}

function baseEditionTableOnce(): Promise<Map<string, BaseEditionRow[]>> {
  if (!baseEditionTable) {
    baseEditionTable = loadBaseEditionTable().catch((error: unknown) => {
      baseEditionTable = null;
      throw error;
    });
  }
  return baseEditionTable;
}

async function attachBaseEditions(ids: string[], source: Map<string, PriceQuote | null>): Promise<void> {
  const catalog = getCatalog();
  const wanted = ids.filter((id) => {
    const card = catalog.cards.find((entry) => entry.id === id);
    const quote = source.get(id);
    return Boolean(card && card.set === "base1" && quote && !quote.variants.some((variant) => editionOf(variant.key)));
  });
  if (wanted.length === 0) return;
  let table: Map<string, BaseEditionRow[]>;
  try {
    table = await baseEditionTableOnce();
  } catch {
    return;
  }
  for (const id of wanted) {
    const card = catalog.cards.find((entry) => entry.id === id);
    const quote = source.get(id);
    const number = printedNumber(card?.num);
    if (!card || !quote || !number) continue;
    const next = applyBaseEditions(quote.variants, table.get(`${number}|${card.name.toLowerCase()}`) ?? []);
    if (next) source.set(id, { ...quote, variants: next });
  }
}

function hasMarket(quote: PriceQuote | null | undefined): boolean {
  return Boolean(quote?.variants.some((variant) => variant.market != null));
}

// A quote with a real price of any kind — a market price or a lowest
// listing — is priced data, not a miss: it caches for the full TTL instead
// of re-fetching every 20 seconds like a quote with nothing at all.
function hasPrice(quote: PriceQuote | null | undefined): boolean {
  return Boolean(quote?.variants.some((variant) => variant.market != null || variant.low != null));
}

export function preferPricedVariants(existing: PriceQuote | null, incoming: PriceQuote | null): PriceQuote | null {
  if (!incoming || !hasMarket(incoming)) return existing;
  if (!existing || !hasMarket(existing)) {
    if (!existing) return incoming;
    return { ...existing, variants: incoming.variants, productUrl: incoming.productUrl ?? existing.productUrl, updatedAt: existing.updatedAt ?? incoming.updatedAt };
  }
  return existing;
}

export async function quotesFor(ids: string[]): Promise<Record<string, PriceQuote | null>> {
  const now = Date.now();
  const missing: string[] = [];
  const result: Record<string, PriceQuote | null> = {};
  for (const id of ids) {
    const hit = cache.get(id);
    const freshFor = hasPrice(hit?.quote) ? TTL_MS : MISS_TTL_MS;
    if (hit && now - hit.at < freshFor) result[id] = hit.quote;
    else missing.push(id);
  }
  if (missing.length === 0) return result;

  const scrydex = await fromScrydexApi(missing);
  let source: Map<string, PriceQuote | null>;
  if (scrydex) {
    source = scrydex;
  } else {
    source = await fromTcgdexApi(missing);
    const missed = missing.filter((id) => !hasMarket(source.get(id)));
    if (missed.length > 0) {
      const pokemon = await fromPokemonApi(missed);
      for (const id of missed) {
        source.set(id, preferPricedVariants(source.get(id) ?? null, pokemon.get(id) ?? null));
      }
    }
  }
  // Last resort for cards the price feeds never priced at all (Japanese
  // cards TCGdex and pokemontcg.io don't carry): TCGplayer's own search
  // has the product and its live listings. No market price comes back
  // with it — the feed shows the lowest listing as a lowest listing,
  // never as a market price.
  const unpriced = missing.filter((id) => {
    const quote = source.get(id) ?? null;
    return !quote || !quote.variants.some((variant) => variant.market != null || variant.low != null);
  });
  if (unpriced.length > 0) {
    const listed = await fromTcgplayerListings(unpriced);
    for (const id of unpriced) {
      const quote = listed.get(id);
      if (quote) source.set(id, quote);
    }
  }
  await attachHoloSiblings(missing, source);
  await assignFinishImages(missing, source);
  await attachBaseEditions(missing, source);
  const fresh: Record<string, PriceQuote | null> = {};
  for (const id of missing) {
    const quote = source.get(id) ?? null;
    cache.set(id, { at: now, quote });
    result[id] = quote;
    fresh[id] = quote;
  }
  recordSnapshots(fresh);
  return result;
}

export function priceSource(quotes: Record<string, PriceQuote | null>): "scrydex" | "pokemon-tcg" | "tcgdex" | "tcgplayer" | "none" {
  for (const quote of Object.values(quotes)) {
    if (quote) return quote.source;
  }
  return "none";
}
