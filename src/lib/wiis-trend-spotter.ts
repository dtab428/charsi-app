import type { CatalogCard } from "./types";

/**
 * wiis.com "Card Trend Spotter" daily risers (slice 3c — batch
 * workers on a heat-ranked queue, Dan Dec 25 ~6:03pm).
 *
 * The audit's heat-source verdict: getcollectr is not usable (no
 * public hot list, no API), but wiis.com publishes a daily Card
 * Trend Spotter — "Rising / accelerating Pokémon & One Piece cards
 * from PriceCharting (smoothed from eBay sold listings)" — as text
 * tables at dated URLs:
 *
 *   https://wiis.com/tcg-card-price-spotter/card-trends-YYYY-MM-DD
 *
 * Verified Dec 26 ~01:11 UTC: the daily pages exist (latest
 * 2026-12-20 at that check — today's page may not be published
 * yet, so the fetcher walks back up to 7 days), with sections
 * "Pokémon — top risers" and "Pokémon — accelerating (7d pace
 * beating 30d)" as tables of:
 *
 *   | Card | Set | Raw $ | 1d | 7d | 30d | Vol/yr |
 *
 * e.g. `| Nidorina #101 | Pokemon Promo | $4.00 | +167% | +85% | +33% | 299 |`
 * (verified from the search index; the live page is fetched as
 * HTML and parsed from its <table> rows, with a markdown-table
 * fallback for text copies of the same page).
 *
 * This is a SEED input only — it never creates fetch work by
 * itself beyond one raw series per newly-rising card, and a riser
 * the catalog cannot resolve unambiguously is skipped, never
 * guessed into a series. A failed fetch (page not published yet,
 * wall, network) degrades to an empty list: the queue still ranks
 * on Charsi's own velocity + value + watches, which are the
 * primary heat inputs. The fetch is cached in-process for 6 hours
 * so 96 poll ticks a day do not fetch the page 96 times.
 */

export type WiisRiser = {
  /** Card name as printed, bracketed variant stripped ("Eevee [Reverse Holo] #74" -> "Eevee"). */
  name: string;
  /** Card number as printed ("101", "18/PCG-P"), or null when the row names none ("Ancient Mew [II]"). */
  number: string | null;
  /** Set name as printed ("Pokemon Promo"), or null when the row names none. */
  setName: string | null;
  /** Raw price in USD cents, or null when the row carries none. */
  rawPriceCents: number | null;
  /** 1d / 7d / 30d moves in percent (+167 -> 167), or null when the row shows a dash. */
  move1dPct: number | null;
  move7dPct: number | null;
  move30dPct: number | null;
  /** Sales volume per year, or null when the row carries none. */
  volumePerYear: number | null;
  /** True when the row came from the "accelerating" section (7d pace beating 30d) rather than "top risers". */
  accelerating: boolean;
  /** Catalog card id when resolved unambiguously, null otherwise. */
  cardId: string | null;
};

/** Pure: the daily Trend Spotter URL for a date (UTC, YYYY-MM-DD). */
export function wiisTrendUrl(date: Date): string {
  const day = date.toISOString().slice(0, 10);
  return `https://wiis.com/tcg-card-price-spotter/card-trends-${day}`;
}

/** Pure: "2026-12-25" for a date, UTC. */
export function wiisDayString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseUsdCents(text: string): number | null {
  const dollar = /\$\s*([\d,]+(?:\.\d{1,2})?)/.exec(text);
  if (!dollar?.[1]) return null;
  const value = Number.parseFloat(dollar[1].replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

function parseMovePct(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed === "–" || trimmed === "-" || trimmed === "—") return null;
  const match = /^([+-]?)\s*([\d,]+(?:\.\d+)?)\s*%$/.exec(trimmed);
  if (!match) return null;
  const value = Number.parseFloat((match[2] ?? "").replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  return match[1] === "-" ? -value : value;
}

function parseVolume(text: string): number | null {
  const match = /^\s*([\d,]+)/.exec(text.trim());
  if (!match?.[1]) return null;
  const value = Number.parseInt(match[1].replace(/,/g, ""), 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Pure: name + number from a Card cell — "Nidorina #101",
 * "Eevee [Reverse Holo] #74", "Deoxys #18/PCG-P",
 * "Latias & Latios GX #170", "Ancient Mew [II]" (no number),
 * "Booster Box" (no number). The bracketed variant is dropped
 * from the name: it is a print detail, not part of the card name
 * the catalog matches on.
 */
export function parseWiisCardCell(text: string): { name: string; number: string | null } {
  const withoutVariant = text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  const numbered = /^(.*?)\s*#\s*([\w][\w/.-]*)\s*$/.exec(withoutVariant);
  if (numbered) {
    return { name: (numbered[1] ?? "").trim(), number: numbered[2] ?? null };
  }
  return { name: withoutVariant, number: null };
}

/** Pure: one table row (7+ cells: Card | Set | Raw $ | 1d | 7d | 30d | Vol/yr) onto a riser, or null when the row is a header, a markdown separator, or unreadable. */
export function parseWiisRiserRow(cells: string[], accelerating: boolean): WiisRiser | null {
  if (cells.length < 7) return null;
  const cardText = (cells[0] ?? "").trim();
  if (!cardText || /^card$/i.test(cardText) || /^[-:]+$/.test(cardText)) return null;
  const { name, number } = parseWiisCardCell(cardText);
  if (!name) return null;
  const setName = (cells[1] ?? "").trim() || null;
  return {
    name,
    number,
    setName,
    rawPriceCents: parseUsdCents(cells[2] ?? ""),
    move1dPct: parseMovePct(cells[3] ?? ""),
    move7dPct: parseMovePct(cells[4] ?? ""),
    move30dPct: parseMovePct(cells[5] ?? ""),
    volumePerYear: parseVolume(cells[6] ?? ""),
    accelerating,
    cardId: null,
  };
}

/** Strip tags + decode the entities pages actually use (same shape as the free lane's stripHtml). */
function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** The data rows of every <table> in a page, as text cells. */
function extractTableRows(html: string): string[][] {
  const rows: string[][] = [];
  const rowMatches = html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const body = rowMatch[1] ?? "";
    const cells: string[] = [];
    const cellMatches = body.matchAll(/<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi);
    for (const cellMatch of cellMatches) cells.push(stripTags(cellMatch[1] ?? ""));
    if (cells.length > 0 && cells.some((cell) => cell.length > 0)) rows.push(cells);
  }
  return rows;
}

function isRisersHeading(text: string): boolean {
  return /top risers/i.test(text);
}

function isAcceleratingHeading(text: string): boolean {
  return /accelerating/i.test(text);
}

function isLosersHeading(text: string): boolean {
  return /top losers/i.test(text);
}

/**
 * Pure: the risers off one daily page — HTML or a markdown-text
 * copy. Only the "top risers" and "accelerating" sections are
 * read; "top losers" is never heat. A page that says "Page not
 * found" (today's page not published yet) parses to no rows.
 */
export function parseWiisTrendPage(html: string): WiisRiser[] {
  if (/page not found/i.test(html)) return [];
  const risers: WiisRiser[] = [];
  // HTML tables first: walk the document in order, tracking
  // which section the current heading belongs to. Headings live
  // outside tables, so split the page on heading tags and parse
  // each chunk's tables under that chunk's heading.
  const chunks = html.split(/<h[12][^>]*>/gi);
  let sawHtmlTable = false;
  for (const chunk of chunks) {
    const close = chunk.indexOf("</h");
    const heading = stripTags(close >= 0 ? chunk.slice(0, close) : chunk.slice(0, 120));
    const accelerating = isAcceleratingHeading(heading);
    if (!isRisersHeading(heading) && !accelerating) continue;
    for (const row of extractTableRows(chunk)) {
      sawHtmlTable = true;
      const riser = parseWiisRiserRow(row, accelerating);
      if (riser) risers.push(riser);
    }
  }
  if (sawHtmlTable || risers.length > 0) return risers;
  // No HTML tables (a text copy of the page): same section walk
  // over markdown lines.
  const lines = html.split("\n");
  let section: "risers" | "accelerating" | null = null;
  for (const line of lines) {
    const text = stripTags(line);
    if (isLosersHeading(text)) {
      section = null;
      continue;
    }
    if (isAcceleratingHeading(text)) {
      section = "accelerating";
      continue;
    }
    if (isRisersHeading(text)) {
      section = "risers";
      continue;
    }
    if (section == null) continue;
    if (!text.trim().startsWith("|")) continue;
    const cells = text
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim());
    const riser = parseWiisRiserRow(cells, section === "accelerating");
    if (riser) risers.push(riser);
  }
  return risers;
}

/** Pure: normalize a card name for catalog matching — lowercased, ★/☆ dropped the way aggregator slugs do ("Espeon ☆" -> "espeon", as the riser prints it), punctuation dropped. */
export function normalizeWiisName(name: string): string {
  return name
    .replace(/[★☆]/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pure: compare card numbers — leading zeros ignored ("091" == "91"), the rest exact ("18/PCG-P" only matches itself). */
export function wiisNumbersMatch(a: string | null, b: string | null): boolean {
  if (a == null || b == null) return true;
  const plain = (value: string): string => {
    const match = /^0*(\d+)(.*)$/.exec(value.trim());
    return match ? `${match[1] ?? ""}${match[2] ?? ""}` : value.trim();
  };
  return plain(a).toLowerCase() === plain(b).toLowerCase();
}

export type WiisCatalogCard = Pick<CatalogCard, "id" | "name" | "num" | "set"> & {
  alias?: string;
};

/**
 * Pure: resolve risers to catalog cards. A riser resolves only
 * when exactly one catalog card matches on name (+ number when
 * the row prints one). When several cards share a name + number
 * (same card reprinted across sets), the printed set name breaks
 * the tie — and when it cannot, the riser stays unresolved rather
 * than guessed into the wrong series. Name matching uses the
 * English alias for Japanese cards, the same as the resolver.
 */
export function resolveWiisRisers(
  risers: WiisRiser[],
  cards: WiisCatalogCard[],
  setNameById: Map<string, string> = new Map(),
): WiisRiser[] {
  return risers.map((riser) => {
    const wanted = normalizeWiisName(riser.name);
    const candidates = cards.filter((card) => {
      const names = [card.name, card.alias ?? ""].map((text) => normalizeWiisName(text)).filter(Boolean);
      if (!names.includes(wanted)) return false;
      return wiisNumbersMatch(riser.number, card.num);
    });
    if (candidates.length === 1) return { ...riser, cardId: candidates[0]?.id ?? null };
    if (candidates.length > 1 && riser.setName) {
      const wantedSet = normalizeWiisName(riser.setName);
      const setMatches = candidates.filter((card) => {
        const setName = setNameById.get(card.set);
        return setName != null && (normalizeWiisName(setName) === wantedSet || normalizeWiisName(setName).includes(wantedSet) || wantedSet.includes(normalizeWiisName(setName)));
      });
      if (setMatches.length === 1) return { ...riser, cardId: setMatches[0]?.id ?? null };
    }
    return riser;
  });
}

export type WiisFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** The real page fetcher: one GET, 15s cap, redirects refused. A wall or failure answers ok:false, never throws. */
export async function fetchWiisPage(url: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  try {
    const response = await fetch(url, {
      headers: { "user-agent": "Charsi/1.0 (trend-spotter seed input)", accept: "text/html" },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    return { ok: response.ok, status: response.status, text: () => response.text() };
  } catch {
    return { ok: false, status: 0, text: async () => "" };
  }
}

/** How many days back to walk looking for the latest published daily page (today's may not exist yet). */
export const WIIS_WALK_BACK_DAYS = 7;

export type WiisSpotterResult = {
  /** The day the risers came from (YYYY-MM-DD), or null when no daily page was found. */
  day: string | null;
  risers: WiisRiser[];
};

/** In-process cache: the daily page is fetched at most once per 6 hours per serverless instance. */
const WIIS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let wiisCache: { atMs: number; result: WiisSpotterResult } | null = null;

/** Test hook: forget the cached risers (tests only — never called in production paths). */
export function __resetWiisCache(): void {
  wiisCache = null;
}

/**
 * Fetch the latest daily Card Trend Spotter risers: try today,
 * then walk back up to 7 days (a daily page is published most
 * days, but not every day — the latest at the Dec 26 check was
 * 2026-12-20). A 404 / "Page not found" / wall is a miss, not an
 * error — the next day back is tried, and when no daily page is
 * found at all the answer is an empty list, never a throw. The
 * result is cached 6 hours in-process so the poll ticks share one
 * fetch a day instead of fetching the page 96 times.
 */
export async function fetchWiisRisers(
  now: Date = new Date(),
  deps: { fetchPage?: WiisFetch } = {},
): Promise<WiisSpotterResult> {
  if (wiisCache && Date.now() - wiisCache.atMs < WIIS_CACHE_TTL_MS) return wiisCache.result;
  const fetchPage = deps.fetchPage ?? fetchWiisPage;
  let result: WiisSpotterResult = { day: null, risers: [] };
  for (let back = 0; back <= WIIS_WALK_BACK_DAYS; back++) {
    const date = new Date(now.getTime() - back * 24 * 60 * 60 * 1000);
    const url = wiisTrendUrl(date);
    const page = await fetchPage(url).catch(() => ({ ok: false, status: 0, text: async () => "" }));
    if (!page.ok) continue;
    const html = await page.text().catch(() => "");
    const risers = parseWiisTrendPage(html);
    if (risers.length === 0) continue;
    result = { day: wiisDayString(date), risers };
    break;
  }
  wiisCache = { atMs: Date.now(), result };
  return result;
}
