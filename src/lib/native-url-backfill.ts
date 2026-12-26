import { ebaySoldItemUrl } from "./ebay-links";
import {
  nativeHrefForVenue,
  venueToSource,
  type FreeLaneRawSale,
  type FreeLaneSource,
} from "./free-lane-ebay";
import { gradeScope } from "./grade-scope";

/**
 * Native-venue URL backfill (Dan Dec 25 ~11:52pm): sale rows should
 * link directly to the actual sale — the eBay listing that sold,
 * the Fanatics/Goldin lot — instead of the aggregator page the data
 * was scraped from (e.g. hoshino.com). The data lives in Charsi's
 * own DB after ingestion; the link should be the sale itself.
 *
 * The render path already does the right thing for rows whose url
 * is an eBay /itm/ link (listing-sales-view runs ebaySoldItemUrl,
 * which appends ?nordt=true so the click lands on the sold listing
 * instead of redirecting to an active one). The problem is the
 * stored data: the manual seeds stored the aggregator card page as
 * the citation whenever the eBay item id was not recoverable at
 * seed time. This module is the recovery: re-fetch the aggregator
 * page, parse it with the free-lane adapter (which already extracts
 * native item ids where the page publishes them), and match a
 * parsed sale to a stored row — then rewrite that row's url to the
 * native venue URL.
 *
 * Rules, all load-bearing:
 * - A row's url is rewritten ONLY on a unique match: exactly one
 *   parsed sale matches (card, venue, grade scope, sold date,
 *   price), with a cert match when both sides publish one. Zero
 *   matches or two-or-more matches leave the row untouched — never
 *   attach a link on an ambiguous match.
 * - NEVER invent a URL: a row with no recoverable native link keeps
 *   its aggregator citation. Aggregators whose pages publish no
 *   native id at all (Hoshino, PokeDealFinder, TCGX) can never
 *   produce an update from their own page; those rows stay
 *   aggregator-linked and are reported as such.
 * - eBay rows recover their /itm/ id (CardTrack / Gempire item
 *   links, PSA APR lot # on an eBay house row, TCGParty item
 *   links); Fanatics / Goldin / Heritage rows recover their native
 *   lot link where the page publishes one (CardTrack item cell,
 *   Gempire embedded history). A PSA cert link is a cert page, not
 *   a sale, and never counts as a native link.
 * - The stored url for a seed row is the aggregator CARD page (one
 *   page per card per aggregator), so one fetch per (card,
 *   aggregator) covers every row from that page.
 */

/** One stored price_sales row, as the backfill reads it. */
export type StoredSaleRow = {
  itemId: string;
  cardId: string;
  marketplace: string;
  gradeScope: string;
  priceCents: number;
  /** ISO timestamp or bare date; null when the row carries none. */
  soldAt: string | null;
  certNumber: string | null;
  url: string | null;
};

/** One planned rewrite: the row, its old citation, and its new native link. */
export type BackfillUpdate = {
  itemId: string;
  cardId: string;
  fromUrl: string;
  toUrl: string;
};

/** One row left aggregator-linked, and why. */
export type BackfillSkip = {
  itemId: string;
  cardId: string;
  reason: string;
};

export type BackfillPlan = {
  updates: BackfillUpdate[];
  skipped: BackfillSkip[];
};

/** Pure: the free-lane source a stored URL belongs to, or null when no parser covers it. */
export function aggregatorSourceForUrl(url: string | null): FreeLaneSource | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "cardtrack.com" || host.endsWith(".cardtrack.com")) return "cardtrack";
  if (host === "hoshino.com" || host.endsWith(".hoshino.com")) return "hoshino";
  if (host === "app.tcgparty.com" || host.endsWith(".tcgparty.com")) return "tcgparty";
  if (host === "gempirecards.com" || host.endsWith(".gempirecards.com")) return "gempire";
  if (host === "psacard.com" || host.endsWith(".psacard.com")) return "psa-apr";
  if (host === "pokedealfinder.uk" || host.endsWith(".pokedealfinder.uk")) return "pokedealfinder";
  if (host === "tcgx.gg" || host.endsWith(".tcgx.gg")) return "tcgx";
  return null;
}

/**
 * Pure: the native venue URL for one parsed sale, or null when the
 * page published no native link. eBay + a bare numeric item id is
 * the common shape (the helper appends ?nordt=true so the stored
 * URL is already the permalink); a Fanatics / Goldin / Heritage row
 * whose item cell linked to its native lot returns that lot URL,
 * re-validated against its venue here. A PSA cert link is not a
 * sale link and never counts.
 */
export function nativeUrlForCandidate(row: FreeLaneRawSale): string | null {
  const source = venueToSource(row.venue);
  if (source === "ebay" && row.itemId && /^\d+$/.test(row.itemId)) {
    return ebaySoldItemUrl(`https://www.ebay.com/itm/${row.itemId}`);
  }
  if (source && source !== "ebay") {
    return nativeHrefForVenue(row.venue, row.nativeHref ?? null);
  }
  return null;
}

/** Pure: the calendar day of an ISO timestamp / bare date, or null. */
export function soldDay(value: string | null): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/**
 * Pure: does one parsed sale describe the stored row? The venue
 * must be the row's own marketplace (an eBay candidate never
 * matches a Fanatics row), the grade scope must match exactly
 * (qualifiers included — "PSA-9 (OC)" is not "PSA-9"), the sold
 * day and the all-in price must match, and a cert number present on
 * BOTH sides must agree. A cert on only one side does not block
 * the match — the other fields plus uniqueness decide.
 */
export function candidateMatchesStored(candidate: FreeLaneRawSale, stored: StoredSaleRow): boolean {
  if (venueToSource(candidate.venue) !== stored.marketplace) return false;
  const scope = gradeScope(
    candidate.grader && candidate.grade ? { company: candidate.grader, grade: candidate.grade } : null,
  );
  if (scope !== stored.gradeScope) return false;
  const candidateDay = soldDay(candidate.soldAt);
  const storedDay = soldDay(stored.soldAt);
  if (!candidateDay || !storedDay || candidateDay !== storedDay) return false;
  if (candidate.priceCents == null || candidate.priceCents !== stored.priceCents) return false;
  if (candidate.certNumber && stored.certNumber && candidate.certNumber !== stored.certNumber) return false;
  return true;
}

/** Pure: the stored url is already a native venue link, not an aggregator citation. */
export function isAlreadyNativeUrl(url: string | null, marketplace: string): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (marketplace === "ebay") return host.endsWith("ebay.com") && parsed.pathname.startsWith("/itm/");
  if (marketplace === "fanatics") return host.endsWith("fanaticscollect.com");
  if (marketplace === "goldin") return host.endsWith("goldin.co");
  if (marketplace === "heritage") return host.endsWith("heritageauctions.com") || host.endsWith("ha.com");
  if (marketplace === "alt") return host.endsWith("alt.xyz");
  return false;
}

/**
 * Pure: plan the backfill for one card's stored rows against the
 * parsed sales of each aggregator page that covers them. `parsedBySource`
 * maps each aggregator source to the rows parsed off its card page.
 * `unavailable` names the sources whose page failed to fetch (walled
 * / 404) — rows from those pages are reported "page-unavailable"
 * rather than "no-match", so a wall is never mistaken for a sale
 * that is not on the page. A stored row is updated only when exactly
 * one parsed sale matches it AND that sale carries a native URL.
 * Everything else is reported as skipped with the reason — ambiguous,
 * no native link on the page, no parser for the citation, or already
 * a native link.
 */
export function planBackfillForCard(
  storedRows: StoredSaleRow[],
  parsedBySource: Map<FreeLaneSource, FreeLaneRawSale[]>,
  unavailable: ReadonlySet<FreeLaneSource> = new Set(),
): BackfillPlan {
  const updates: BackfillUpdate[] = [];
  const skipped: BackfillSkip[] = [];
  for (const stored of storedRows) {
    if (isAlreadyNativeUrl(stored.url, stored.marketplace)) {
      skipped.push({ itemId: stored.itemId, cardId: stored.cardId, reason: "already-direct" });
      continue;
    }
    const source = aggregatorSourceForUrl(stored.url);
    if (!source) {
      skipped.push({ itemId: stored.itemId, cardId: stored.cardId, reason: "no-parser" });
      continue;
    }
    if (unavailable.has(source) && (parsedBySource.get(source) ?? []).length === 0) {
      skipped.push({ itemId: stored.itemId, cardId: stored.cardId, reason: "page-unavailable" });
      continue;
    }
    const candidates = (parsedBySource.get(source) ?? []).filter((candidate) =>
      candidateMatchesStored(candidate, stored),
    );
    if (candidates.length === 0) {
      skipped.push({ itemId: stored.itemId, cardId: stored.cardId, reason: "no-match" });
      continue;
    }
    if (candidates.length > 1) {
      skipped.push({ itemId: stored.itemId, cardId: stored.cardId, reason: "ambiguous" });
      continue;
    }
    const native = nativeUrlForCandidate(candidates[0] as FreeLaneRawSale);
    if (!native) {
      skipped.push({ itemId: stored.itemId, cardId: stored.cardId, reason: "no-native-link" });
      continue;
    }
    updates.push({ itemId: stored.itemId, cardId: stored.cardId, fromUrl: stored.url ?? "", toUrl: native });
  }
  return { updates, skipped };
}

/** Pure: escape a value for a single-quoted SQL literal. */
export function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Pure: the UPDATE statements for a plan, one per rewritten row,
 * keyed on the item_id primary key. The SQL is the artifact the
 * Neon route applies — the script writes it, a human (or the
 * parent's browser task) runs it after the read-only verification.
 */
export function backfillUpdateSql(plan: BackfillPlan): string {
  const lines = [
    "-- Native-venue URL backfill (Dan Dec 25 ~11:52pm): rewrite price_sales.url",
    "-- from the aggregator citation to the native sale link, one row per",
    "-- unique (card, venue, grade, date, price) match. Never invents a URL:",
    "-- rows with no recoverable native link are not in this file.",
    `-- ${plan.updates.length} row(s) rewritten, ${plan.skipped.length} row(s) left aggregator-linked.`,
    "",
  ];
  for (const update of plan.updates) {
    lines.push(
      `UPDATE price_sales SET url = ${sqlLiteral(update.toUrl)} WHERE item_id = ${sqlLiteral(update.itemId)}; -- ${update.cardId} (was ${update.fromUrl})`,
    );
  }
  return lines.join("\n") + "\n";
}
