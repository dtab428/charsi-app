import { pickVariant, saleAverages } from "./facts";
import { editionOf, endsLabel, listedLabel, money, quoteDate, type Edition } from "./format";
import { affiliateUrl, altSearchUrl, cardmarketSearchUrl, fanaticsSearchUrl, ebaySearchUrl, facebookSearchUrl, finishTerm, goldinSearchUrl, httpsHref, tcgplayerProductUrl, tcgplayerSearchUrl, type Grading } from "./links";
import { dealBand, pctOfMarket, type DealBand } from "./market-value";
import type { Listing, ListingLane, Pin, PriceQuote, PublicCard, VariantQuote } from "./types";
import { isWear, WEAR_LABEL, type Wear } from "./wear";

export type MoneyFormat = (amount: number | null | undefined, currency: string) => string;

export type SourceFilter = "all" | "tcgplayer" | "cardmarket" | "ebay";
export type Company = "PSA" | "BGS" | "CGC" | "TAG" | "SGC";
export type Condition = "all" | "raw" | Company;
export type WearFilter = Wear | "any";
export type Filters = { source: SourceFilter; condition: Condition; grade: string; wear: WearFilter };

export const COMPANIES: Company[] = ["PSA", "BGS", "CGC", "TAG", "SGC"];
const WHOLE = ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1"];
const HALVES = ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5.5", "5", "4", "3", "2", "1"];
export const GRADES: Record<Company, string[]> = {
  PSA: WHOLE,
  // BGS grades a 10 as Pristine — the wheel offers it as the top
  // option ("10 Pristine"), above the plain 10. It is a real grade
  // string elsewhere in the system (popcount "PRI", sales data), so
  // validation accepts it anywhere a BGS grade is checked.
  BGS: ["10 Pristine", ...HALVES],
  CGC: HALVES,
  TAG: HALVES,
  SGC: HALVES,
};
export const DEFAULT_FILTERS: Filters = { source: "all", condition: "all", grade: "10", wear: "any" };

export type FeedSource = "tcgplayer" | "cardmarket" | "ebay" | "scrydex" | "pin";

export type FeedRow = {
  id: string;
  source: FeedSource;
  badge?: string;
  label: string;
  sub: string | null;
  value: string;
  when: string | null;
  image?: string | null;
  href: string | null;
  link: boolean;
  /** A link row standing in for absent listings (e.g. "No live listings
      right now") — rendered as a single quiet line, not a full card. */
  quiet?: boolean;
  /**
   * Slice 18C (§34.7): % of market value for a live eBay row — the
   * row's price against the comp estimate for this card+grade, with
   * the market figure beside it. Absent when the estimate is hidden
   * or when the row's currency is not USD (a % across currencies
   * would be a made-up number).
   */
  pctOfMarket?: { pct: number; marketCents: number; band: DealBand } | null;
  at: number;
  /** Listed date as ms epoch (both kinds), for the 8-day freshness split —
      auctions age by when they were listed, not when they end. Absent when
      eBay gave no creation date; undated rows are never treated as stale. */
  listedAt?: number;
  order: number;
};

/** The market answer, as labelled parts — not one joined sentence, so the
    UI can render it as a stat strip with Market as the hero. Only real
    numbers, never invented; a part with no data is null and is omitted. */
export type FeedSummary = {
  /** The view the numbers are for, e.g. "PSA 8", "Raw", "All". */
  label: string;
  /** Live listing price range, e.g. "$2,640–$15,000". Null with no live listings. */
  liveRange: string | null;
  /** Number of priced live listings. Null with none. */
  liveCount: number | null;
  /** Market price, e.g. "$690". Null when the feeds have none — and, in
      a graded view, null when no graded quote exists even if a raw
      market price does: a raw number must never sit under a grade chip.
      See marketNote. */
  market: string | null;
  /** The honest hero when the graded view has no graded quote AND
      Charsi has no recorded sales for the card+grade: "No PSA 8
      price in free feeds — raw card $1,900, stale since May 18, 2026".
      The UI renders "—" for Market with this text inline. Null when the
      hero shows a real market price, when recorded sales exist (the
      graded panel is the price answer then), or there is no raw number
      to cite. */
  marketNote: string | null;
  /** Source of the market price, e.g. "Scrydex" / "TCGplayer". Null with no market price. */
  marketSource: string | null;
  /** Freshness of the market price, e.g. "Refreshed Jun 2, 2026" or
      "Stale since May 18, 2026". Null with no market price or no date. */
  marketWhen: string | null;
  /** 7-day sold average, e.g. "$196.25". Null when none. */
  soldAvg7: string | null;
  /** Source + scope + freshness of the 7-day sold average, e.g.
      "Cardmarket · raw · As of Jul 12, 2026". Null with no average. */
  soldAvg7Note: string | null;
  /**
   * Slice 18C (§34.7): the comp estimate for the active view — the
   * median of newest verified sales for the exact card+grade, from
   * Charsi's own recorded sales. Null when the estimate is hidden or
   * nothing is stored; compMarketNote says why ("Sales disagree — no
   * comp estimate", "Thin market", or the sale count behind it).
   * Optional so older summaries without comp data stay valid.
   */
  compMarket?: string | null;
  compMarketNote?: string | null;
};

export type Feed = {
  ended: FeedRow[];
  live: FeedRow[];
  /** Market-price / reference rows — never sales. "Ended recently" is
      for sales only; a market price, a lowest listing, or a link out to
      sold listings belongs here, not there. */
  reference: FeedRow[];
  more: FeedRow[];
  notice: string | null;
  empty: string | null;
  /** The market answer first, the lanes the evidence below it. Null when
      no part has a number at all. */
  summary: FeedSummary | null;
};

const TOP = Number.MAX_SAFE_INTEGER;

function allowed(filter: SourceFilter, source: FeedSource): boolean {
  if (filter === "all") return true;
  if (filter === "tcgplayer") return source === "tcgplayer" || source === "scrydex";
  if (filter === "cardmarket") return source === "cardmarket";
  return source === "ebay";
}

function stamp(value: string | null | undefined): number {
  if (!value) return 0;
  const time = Date.parse(value.replace(/\//g, "-"));
  return Number.isNaN(time) ? 0 : time;
}

// Upstream dates more than 30 days old are stale, never current: a
// market price refreshed May 18 must not render as today's price.
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
function freshnessLabel(value: string | null | undefined, freshPrefix = "Refreshed"): string | null {
  const date = quoteDate(value);
  if (!date) return null;
  const time = stamp(value);
  if (!time) return `${freshPrefix} ${date}`;
  return Date.now() - time > STALE_MS ? `Stale since ${date}` : `${freshPrefix} ${date}`;
}

function sourceName(source: FeedSource): string {
  if (source === "scrydex") return "Scrydex";
  if (source === "tcgplayer") return "TCGplayer";
  if (source === "cardmarket") return "Cardmarket";
  if (source === "ebay") return "eBay";
  return "Pinned";
}

function time(value: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function listingRow(listing: Listing, kind: "auction" | "bin", index: number, show: MoneyFormat, compMedianCents: number | null = null): FeedRow {
  // Dec 22 (live page check): the $35,000 PSA 8 sat under one "LIVE
  // NOW" heading with no format label — Dan could not tell it was Buy
  // It Now. Every live row says which format it is, first in its sub.
  const parts =
    kind === "auction"
      ? ["Auction", listing.bids != null ? `${listing.bids} ${listing.bids === 1 ? "bid" : "bids"}` : null, listing.shipping, listing.condition]
      : ["Buy It Now", listing.shipping, listing.condition];
  // Slice 18C (§34.7): % of market value on the live row — the row's
  // price against the comp estimate. USD only: the estimate is a USD
  // figure, and a % across currencies would be invented. No estimate,
  // no % — the row renders exactly as before.
  const pct =
    listing.currency === "USD" && listing.price != null ? pctOfMarket(Math.round(listing.price * 100), compMedianCents) : null;
  const band = dealBand(pct);
  return {
    id: `${kind}-${listing.url}`,
    source: "ebay",
    label: listing.title,
    sub: parts.filter(Boolean).join(" · ") || null,
    value: show(listing.price, listing.currency),
    image: listing.image,
    when: kind === "auction" ? endsLabel(listing.endsAt) : listedLabel(listing.listedAt),
    href: affiliateUrl(listing.url),
    link: false,
    pctOfMarket: pct != null && band != null && compMedianCents != null ? { pct, marketCents: compMedianCents, band } : null,
    at: kind === "auction" ? time(listing.endsAt) : time(listing.listedAt),
    // Listed date for the freshness split — both kinds age by listedAt.
    listedAt: time(listing.listedAt),
    order: index,
  };
}

function laneLinkRow(card: PublicCard, lane: ListingLane, kind: "auction" | "bin", grading: Grading | null, order: number, finish = "", wear?: Wear, edition?: Edition | null, raw = false): FeedRow {
  const graded = grading ? ` · ${grading.company} ${grading.grade}` : "";
  // An empty auction lane is a true empty lane, not a broken search.
  // Dec 22, live: no PSA 8 Espeon Gold Star auction is live, so the
  // auction search returns 0 results — but the page linked out to it as
  // if it were a live lane. Say so plainly and point at the Buy It Now
  // search instead, where the live copies are. Only when eBay actually
  // answered with nothing (status "empty", no notice): while the lane
  // is still loading the caller passes the "Checking eBay" notice, and
  // unconfigured/error lanes keep their fallback link below.
  if (kind === "auction" && lane.status === "empty" && !lane.notice) {
    const gradeWords = grading ? ` ${grading.company} ${grading.grade}` : "";
    return {
      id: `auction-link${graded}`,
      source: "ebay",
      label: `Auctions${graded}`,
      sub: `No live${gradeWords} auctions right now — see Buy It Now.`,
      value: "Open eBay",
      when: null,
      href: ebaySearchUrl(card, "bin", grading, finish, wear, edition, raw),
      link: true,
      quiet: true,
      at: 0,
      order,
    };
  }
  let sub = kind === "auction" ? "Ending soonest first" : "Newest listings first";
  if (lane.status === "unconfigured") sub += ". Live listings appear here once an eBay key is connected.";
  else if (lane.status === "empty") sub = lane.notice ?? "No live listings right now. Open eBay to check.";
  else if (lane.status === "error") sub = lane.notice ?? "eBay didn’t answer. Open eBay instead.";
  return {
    id: `${kind}-link${graded}`,
    source: "ebay",
    label: kind === "auction" ? `Auctions${graded}` : `Buy It Now${graded}`,
    sub,
    value: "Open eBay",
    when: null,
    href: grading || finish || wear || edition ? ebaySearchUrl(card, kind, grading, finish, wear, edition, raw) : lane.searchUrl || ebaySearchUrl(card, kind),
    link: true,
    // This row stands in for absent listings — a quiet line, not a card.
    quiet: true,
    at: 0,
    order,
  };
}

function marketSub(variant: { label: string; low: number | null; high: number | null; currency: string }, show: MoneyFormat, source: FeedSource): string {
  const range = variant.low != null && variant.high != null ? ` Listings ${show(variant.low, variant.currency)}–${show(variant.high, variant.currency)}.` : "";
  // The market price is a raw, Near Mint sales number — say so plainly,
  // with the source, every time it renders.
  return `${variant.label} · raw, Near Mint, from ${sourceName(source)} sales.${range}`;
}

// The lowest listing, labelled as what it is: the printing, the condition
// the cheapest copy is in (often not Near Mint), and how many listings
// TCGplayer has. Never a market price.
function lowestSub(variant: VariantQuote): string {
  const parts = [variant.label];
  if (variant.lowCondition) parts.push(variant.lowCondition);
  parts.push(
    variant.listings != null
      ? `${variant.listings} ${variant.listings === 1 ? "listing" : "listings"} on TCGplayer`
      : "lowest listing on TCGplayer",
  );
  return parts.join(" · ");
}

// The wear of a TCGplayer condition label, for opening the product page on
// the condition the lowest listing was quoted in. Null when the label
// isn't a known wear — the caller links the bare product page then.
function wearForLabel(label: string | null | undefined): Wear | null {
  if (!label) return null;
  const hit = (Object.keys(WEAR_LABEL) as Wear[]).find((wear) => WEAR_LABEL[wear].toLowerCase() === label.toLowerCase());
  return hit ?? null;
}

// The product page for the lowest listing, opened on the cheapest copy's
// condition so the page shows the listing quoted — not the Near Mint one.
// Falls back to the bare product page (or the search, when no product id
// is known at all).
function lowestHref(card: PublicCard, quote: PriceQuote | null | undefined, variant: VariantQuote): string {
  const product = httpsHref(variant.productUrl ?? quote?.productUrl, tcgplayerSearchUrl(card));
  const wear = wearForLabel(variant.lowCondition);
  if (!wear) return affiliateUrl(product);
  return affiliateUrl(tcgplayerProductUrl(product, variant.key, wear));
}

export function buildFeed(input: {
  card: PublicCard;
  modifiers: string[];
  quote: PriceQuote | null | undefined;
  variantKey: string | null;
  auctions: ListingLane;
  buyNow: ListingLane;
  pin: Pin;
  filters: Filters;
  format?: MoneyFormat;
  ask?: number | null;
  /**
   * Slice 18C (§34.7): the comp estimate for the active view — the
   * median of newest verified sales for the exact card+grade, or
   * nulls when hidden / nothing stored. Live eBay rows show their %
   * of market value against it; the strip shows it as a stat.
   */
  comp?: { medianCents: number | null; estimateHidden: boolean; saleCount: number; thinMarket: boolean } | null;
}): Feed {
  const { card, modifiers, quote, variantKey, auctions, buyNow, pin, filters } = input;
  const show = input.format ?? money;
  const ended: FeedRow[] = [];
  const live: FeedRow[] = [];
  const reference: FeedRow[] = [];
  const more: FeedRow[] = [];
  let notice: string | null = null;
  const keep = (source: FeedSource) => allowed(filters.source, source);
  const averages = filters.source === "cardmarket" ? ended : more;
  // Summary inputs, filled by whichever branch runs: the market price for
  // the active view and the 7-day Cardmarket sold average, if either exists.
  let summaryMarket: { amount: number; currency: string } | null = null;
  let summaryMarketSource: string | null = null;
  let summaryMarketWhen: string | null = null;
  let summaryMarketNote: string | null = null;
  let summarySold7: number | null = null;
  let summarySold7Note: string | null = null;
  // The 7-day Cardmarket average is a raw number in every view — label
  // it with source + scope + freshness, or do not show it.
  function soldAvg7Note(sales: { avg7: number | null } | null): string | null {
    if (!sales || sales.avg7 == null) return null;
    const fresh = freshnessLabel(quote?.cardmarket?.updatedAt, "As of");
    return ["Cardmarket", "raw", fresh].filter(Boolean).join(" · ");
  }

  if (filters.condition === "raw" || filters.condition === "all") {
    const wear: WearFilter = filters.condition === "all" ? "any" : filters.wear === "any" || isWear(filters.wear) ? filters.wear : "any";
    const openWear = wear === "any";
    const variant = quote?.variants.find((entry) => entry.key === variantKey) ?? pickVariant(modifiers, quote?.variants ?? []);
    const marketSource: FeedSource = quote?.source === "scrydex" ? "scrydex" : "tcgplayer";
    const marketWear: Wear = openWear ? "NM" : wear;
    const marketHref = affiliateUrl(tcgplayerProductUrl(httpsHref(variant?.productUrl ?? quote?.productUrl, tcgplayerSearchUrl(card)), variant?.key, marketWear));
    const nearMintHref = affiliateUrl(tcgplayerProductUrl(httpsHref(variant?.productUrl ?? quote?.productUrl, tcgplayerSearchUrl(card)), variant?.key, "NM"));
    const cardmarketHref = httpsHref(quote?.cardmarket?.url, cardmarketSearchUrl(card));
    const sales = saleAverages(quote, variant);
    if (variant?.market != null) {
      summaryMarket = { amount: variant.market, currency: variant.currency };
      summaryMarketSource = sourceName(marketSource);
      summaryMarketWhen = freshnessLabel(quote?.updatedAt);
    }
    if (sales?.avg7 != null) {
      summarySold7 = sales.avg7;
      summarySold7Note = soldAvg7Note(sales);
    }

    if (keep("ebay")) {
      // A link out to sold listings, not a sale — reference, not "Ended".
      reference.push({
        id: "ebay-sold",
        source: "ebay",
        label: "Recent eBay sales",
        sub: "Sold listings, newest first",
        value: "Open eBay",
        when: null,
        href: ebaySearchUrl(card, "sold", null, finishTerm(variant?.key), openWear ? null : wear, editionOf(variant?.key)),
        link: true,
        // No sold rows live in the feed — this is a link out, not a
        // listing, so it renders as a quiet line, not a full card.
        quiet: true,
        at: TOP,
        order: 0,
      });
    }

    if (variant && keep(marketSource) && (openWear || wear === "NM")) {
      const stamped = freshnessLabel(quote?.updatedAt);
      if (variant.market != null) {
        reference.push({
          id: "market",
          source: marketSource,
          label: `${sourceName(marketSource)} market price`,
          sub: marketSub(variant, show, marketSource),
          value: show(variant.market, variant.currency),
          when: stamped,
          href: marketHref,
          link: false,
          at: stamp(quote?.updatedAt),
          order: 0,
        });
        if (variant.low != null || variant.mid != null || variant.high != null) {
          more.push({
            id: "range",
            source: marketSource,
            label: "Price range",
            sub: `${variant.label} · raw, Near Mint · Mid ${show(variant.mid, variant.currency)}`,
            value: `${show(variant.low, variant.currency)} – ${show(variant.high, variant.currency)}`,
            when: stamped,
            href: marketHref,
            link: false,
            at: 0,
            order: 0,
          });
        }
      } else if (variant.low != null) {
        // No market price, but TCGplayer has live listings: show the
        // lowest listing as a lowest listing — never as a market price.
        reference.push({
          id: "lowest-listing",
          source: marketSource,
          label: "Lowest listing",
          sub: lowestSub(variant),
          value: show(variant.low, variant.currency),
          when: stamped,
          href: lowestHref(card, quote, variant),
          link: false,
          at: 0,
          order: 0,
        });
      } else {
        // The printing is known but TCGplayer has no market price and no
        // live listing price for it: link to the product page instead of
        // a dead "Market price —" row.
        reference.push({
          id: "market-missing",
          source: "tcgplayer",
          label: "TCGplayer",
          sub: "Open the live page",
          value: "Open",
          when: null,
          href: marketHref,
          link: true,
          at: 0,
          order: 9,
        });
      }
    } else if (keep(marketSource) && !openWear && wear !== "NM") {
      const label = WEAR_LABEL[wear];
      if (input.ask === undefined) {
        /* the page is still asking TCGplayer for this condition */
      } else if (input.ask == null) {
        reference.push({
          id: "ask-missing",
          source: marketSource,
          label: `${label} ask`,
          sub: `No ${label} listing came back for this printing.`,
          value: "Open TCGplayer",
          when: null,
          href: marketHref,
          link: true,
          at: 0,
          order: 0,
        });
      } else {
        reference.push({
          id: "ask",
          source: marketSource,
          label: `${label} ask`,
          sub: `${variant?.label ?? "This printing"} · lowest TCGplayer listing.`,
          value: show(input.ask, "USD"),
          when: "Live now",
          href: marketHref,
          link: false,
          at: 0,
          order: 0,
        });
      }
      if (variant?.market != null) {
        more.push({
          id: "nm-market",
          source: marketSource,
          label: "Near Mint market",
          sub: `${variant.label} · raw, Near Mint, from ${sourceName(marketSource)} sales, kept beside this condition.`,
          value: show(variant.market, variant.currency),
          when: freshnessLabel(quote?.updatedAt),
          href: nearMintHref,
          link: false,
          at: 0,
          order: 0,
        });
      }
    } else if (!variant && keep("tcgplayer")) {
      reference.push({
        id: "market-missing",
        source: "tcgplayer",
        label: "TCGplayer",
        sub: quote === null ? "No quote came back for this card" : "Open the live page",
        value: "Open",
        when: null,
        href: marketHref,
        link: true,
        at: 0,
        order: 9,
      });
    }

    if (keep("cardmarket")) {
      if (sales) {
        const when = freshnessLabel(quote?.cardmarket?.updatedAt, "As of");
        const at = stamp(quote?.cardmarket?.updatedAt);
        const periods: [number | null, string][] = [
          [sales.avg1, "Yesterday"],
          [sales.avg7, "7-day average"],
          [sales.avg30, "30-day average"],
        ];
        periods.forEach(([value, label], index) => {
          if (value == null) return;
          averages.push({
            id: `cardmarket-${index}`,
            source: "cardmarket",
            label: "Sold average",
            sub: `${label} · raw, ungraded`,
            value: show(value, "EUR"),
            when,
            href: cardmarketHref,
            link: false,
            at,
            order: index + 1,
          });
        });
        if (sales.trend != null) {
          more.push({ id: "trend", source: "cardmarket", label: "Trend price", sub: "Raw, ungraded", value: show(sales.trend, "EUR"), when, href: cardmarketHref, link: false, at: 0, order: 1 });
        }
        if (sales.low != null) {
          more.push({ id: "low", source: "cardmarket", label: "Lowest listing", sub: "Raw, ungraded", value: show(sales.low, "EUR"), when, href: cardmarketHref, link: false, at: 0, order: 2 });
        }
      } else {
        averages.push({
          id: "cardmarket-missing",
          source: "cardmarket",
          label: "Cardmarket",
          sub: "No euro sale average for this card",
          value: "Open",
          when: null,
          href: cardmarketHref,
          link: true,
          at: 0,
          order: 9,
        });
      }
    }

    if (keep("ebay")) {
      const auctionRows = auctions.status === "live" ? auctions.listings.map((listing, index) => listingRow(listing, "auction", index, show, input.comp?.medianCents ?? null)).sort((a, b) => a.at - b.at) : [];
      const binRows = buyNow.status === "live" ? buyNow.listings.map((listing, index) => listingRow(listing, "bin", index, show, input.comp?.medianCents ?? null)).sort((a, b) => b.at - a.at) : [];
      const asked = finishTerm(variant?.key);
      const edition = editionOf(variant?.key);
      const listedWear = openWear ? undefined : wear;
      live.push(...(auctionRows.length > 0 ? auctionRows : [laneLinkRow(card, auctions, "auction", null, 0, asked, listedWear, edition, filters.condition === "raw")]));
      live.push(...(binRows.length > 0 ? binRows : [laneLinkRow(card, buyNow, "bin", null, 1, asked, listedWear, edition, filters.condition === "raw")]));
      if (filters.condition === "all") notice = "Live listings include raw cards and graded slabs. Choose Raw or a grade to narrow them.";
      else if (!openWear && auctionRows.length + binRows.length === 0) notice = `No ${WEAR_LABEL[wear]} listing stated that condition. The eBay link searches it.`;
    }

    if (filters.source === "all") {
      if (pin.price.trim()) {
        const label = pin.source === "facebook" ? "Facebook" : pin.source === "discord" ? "Discord" : "Pinned";
        live.push({ id: "pin", source: "pin", badge: label, label: pin.note.trim() || "A price you saw", sub: "Pinned by you", value: pin.price.trim(), when: null, href: null, link: false, at: 0, order: 9 });
      }
      more.push({ id: "facebook", source: "pin", badge: "Facebook", label: "Marketplace search", sub: "Opens Facebook. Not scanned.", value: "Open", when: null, href: facebookSearchUrl(card), link: true, at: 0, order: 8 });
      more.push({ id: "goldin", source: "pin", badge: "Goldin", label: "Goldin search", sub: "Auction house results", value: "Open", when: null, href: goldinSearchUrl(card), link: true, at: 0, order: 9 });
      more.push({ id: "fanatics", source: "pin", badge: "Fanatics", label: "Fanatics Collect search", sub: "Opens a web search of their site. Not scanned.", value: "Open", when: null, href: fanaticsSearchUrl(card), link: true, at: 0, order: 10 });
      more.push({ id: "alt", source: "pin", badge: "ALT", label: "ALT search", sub: "Opens a web search of their site. Not scanned.", value: "Open", when: null, href: altSearchUrl(card), link: true, at: 0, order: 11 });
    }
  } else {
    const grading: Grading = { company: filters.condition, grade: filters.grade };
    const printing = quote?.variants.find((entry) => entry.key === variantKey) ?? null;
    const asked = finishTerm(printing?.key);
    const printingLabel = printing && asked ? ` · ${printing.label}` : "";
    const hits = (quote?.graded ?? []).filter((entry) => entry.company === grading.company && entry.grade === grading.grade);
    // Charsi's own recorded sales are primary: when the comp has rows
    // for this card+grade, the free-feed "no price" language never
    // leads — the graded panel carries the comp estimate with the
    // sales list, and the strip shows no dead end. The free-feed
    // fallback below only speaks when nothing is recorded yet.
    const hasRecordedSales = (input.comp?.saleCount ?? 0) > 0;
    if (filters.source === "all") {
      hits.forEach((entry, index) => {
        // A graded market quote is a market price, not a sale — reference.
        reference.push({
          id: `graded-${entry.company}-${entry.grade}-${index}`,
          source: "scrydex",
          label: `${entry.company} ${entry.grade}`,
          sub: `Low ${show(entry.low, entry.currency)} · High ${show(entry.high, entry.currency)}`,
          value: show(entry.market, entry.currency),
          when: freshnessLabel(quote?.updatedAt),
          href: null,
          link: false,
          at: TOP - 1,
          order: index,
        });
      });
    }
    if (keep("ebay")) {
      reference.push({
        id: "ebay-sold-graded",
        source: "ebay",
        label: `Recent eBay sales · ${grading.company} ${grading.grade}${printingLabel}`,
        sub: "Sold listings, newest first",
        value: "Open eBay",
        when: null,
        href: ebaySearchUrl(card, "sold", grading, asked, null, editionOf(printing?.key)),
        link: true,
        // No sold rows live in the feed — this is a link out, not a
        // listing, so it renders as a quiet line, not a full card.
        quiet: true,
        at: TOP,
        order: 0,
      });
      const auctionRows = auctions.status === "live" ? auctions.listings.map((listing, index) => listingRow(listing, "auction", index, show, input.comp?.medianCents ?? null)).sort((a, b) => a.at - b.at) : [];
      const binRows = buyNow.status === "live" ? buyNow.listings.map((listing, index) => listingRow(listing, "bin", index, show, input.comp?.medianCents ?? null)).sort((a, b) => b.at - a.at) : [];
      const edition = editionOf(printing?.key);
      live.push(...(auctionRows.length > 0 ? auctionRows : [laneLinkRow(card, auctions, "auction", grading, 0, asked, undefined, edition)]));
      live.push(...(binRows.length > 0 ? binRows : [laneLinkRow(card, buyNow, "bin", grading, 1, asked, undefined, edition)]));
    }
    const rawVariant = quote?.variants.find((entry) => entry.key === variantKey) ?? pickVariant([], quote?.variants ?? []);
    const marketSource: FeedSource = quote?.source === "scrydex" ? "scrydex" : "tcgplayer";
    if (rawVariant && rawVariant.market != null && keep(marketSource)) {
      reference.push({
        id: "raw-beside-grade",
        source: marketSource,
        label: `${sourceName(marketSource)} market price`,
        sub: `${rawVariant.label} · raw, Near Mint, from ${sourceName(marketSource)} sales`,
        value: show(rawVariant.market, rawVariant.currency),
        when: freshnessLabel(quote?.updatedAt),
        href: affiliateUrl(tcgplayerProductUrl(httpsHref(rawVariant.productUrl ?? quote?.productUrl, tcgplayerSearchUrl(card)), rawVariant.key)),
        link: false,
        at: stamp(quote?.updatedAt),
        order: 2,
      });
    } else if (rawVariant && rawVariant.low != null && keep(marketSource)) {
      // No raw market price beside this grade, but TCGplayer has live
      // listings: the lowest listing, labelled as one.
      reference.push({
        id: "raw-lowest-listing",
        source: marketSource,
        label: "Raw lowest listing",
        sub: `${lowestSub(rawVariant)} · ungraded`,
        value: show(rawVariant.low, rawVariant.currency),
        when: freshnessLabel(quote?.updatedAt),
        href: lowestHref(card, quote, rawVariant),
        link: false,
        at: stamp(quote?.updatedAt),
        order: 2,
      });
    }
    const rawSales = saleAverages(quote, rawVariant);
    // The hero Market in a graded view is the GRADED quote only. A raw
    // market price never stands in for it: with no graded quote the hero
    // is "—" and the raw number is cited inline, labelled raw, with its
    // date (see marketNote) — but only when Charsi has no recorded
    // sales for this card+grade. With recorded sales the graded panel
    // is the price answer and this note stays silent.
    if (hits.length > 0 && hits[0].market != null) {
      summaryMarket = { amount: hits[0].market, currency: hits[0].currency };
      summaryMarketSource = "Scrydex";
      summaryMarketWhen = freshnessLabel(quote?.updatedAt);
    } else if (rawVariant?.market != null && !hasRecordedSales) {
      const fresh = freshnessLabel(quote?.updatedAt);
      summaryMarketNote = `No ${grading.company} ${grading.grade} price in free feeds — raw card ${show(rawVariant.market, rawVariant.currency)}${fresh ? `, ${fresh.charAt(0).toLowerCase()}${fresh.slice(1)}` : ""}`;
    }
    if (rawSales?.avg7 != null) {
      summarySold7 = rawSales.avg7;
      summarySold7Note = soldAvg7Note(rawSales);
    }
    if (rawSales && keep("cardmarket")) {
      const cardmarketHref = httpsHref(quote?.cardmarket?.url, cardmarketSearchUrl(card));
      const periods: [number | null, string, number][] = [
        [rawSales.avg1, "Yesterday", 3],
        [rawSales.avg7, "7-day average", 4],
        [rawSales.avg30, "30-day average", 5],
      ];
      periods.forEach(([value, label, order]) => {
        if (value == null) return;
        averages.push({
          id: `raw-cm-${order}`,
          source: "cardmarket",
          label: "Raw sold average",
          sub: `${label} · raw, ungraded`,
          value: show(value, "EUR"),
          when: freshnessLabel(quote?.cardmarket?.updatedAt, "As of"),
          href: cardmarketHref,
          link: false,
          at: stamp(quote?.cardmarket?.updatedAt),
          order,
        });
      });
    }
    if (hits.length === 0) {
      // The no-graded-quote half of this notice moved into the strip as
      // marketNote (the "—" hero with the raw number cited inline); what
      // stays here is the live-rows scope, which the strip renders too.
      // With recorded sales the free-feed blame never appears either —
      // the notice is just the scope line.
      notice =
        rawVariant?.market != null || hasRecordedSales
          ? `Live rows are ${grading.company} ${grading.grade} listings.`
          : `No ${grading.company} ${grading.grade} sold price in the free feeds. Live rows are ${grading.company} ${grading.grade} listings.`;
    }
  }

  ended.sort((a, b) => b.at - a.at || a.order - b.order);
  reference.sort((a, b) => b.at - a.at || a.order - b.order);
  more.sort((a, b) => a.order - b.order);

  // No source picker anymore (Dan Dec 25 ~11:38pm) — the Desk and
  // the card page always read all sources, so the empty line must
  // not tell the user to "Try All sources"; they are already there.
  const empty = ended.length + live.length + reference.length === 0 ? "Nothing for this view yet." : null;
  // The market answer, as labelled parts for the stat strip: the active
  // view, the live range over the priced listings (majority currency when
  // a lane mixes them), the market price, and the 7-day sold average. Any
  // part that has no data is left out; with no numbers at all there is no
  // summary.
  const livePriced: { price: number; currency: string }[] = [];
  for (const lane of [auctions, buyNow]) {
    if (lane.status !== "live") continue;
    for (const listing of lane.listings) {
      if (listing.price != null) livePriced.push({ price: listing.price, currency: listing.currency });
    }
  }
  const byCurrency = new Map<string, number[]>();
  for (const entry of livePriced) {
    const bucket = byCurrency.get(entry.currency);
    if (bucket) bucket.push(entry.price);
    else byCurrency.set(entry.currency, [entry.price]);
  }
  let liveGroup: { currency: string; prices: number[] } | null = null;
  for (const [currency, prices] of byCurrency) {
    if (!liveGroup || prices.length > liveGroup.prices.length) liveGroup = { currency, prices };
  }
  const viewLabel = filters.condition === "raw" ? "Raw" : filters.condition === "all" ? "All" : `${filters.condition} ${filters.grade}`;
  const liveRange = liveGroup
    ? (() => {
        const low = Math.min(...liveGroup.prices);
        const high = Math.max(...liveGroup.prices);
        return low === high ? show(low, liveGroup.currency) : `${show(low, liveGroup.currency)}–${show(high, liveGroup.currency)}`;
      })()
    : null;
  // Slice 18C (§34.7): the comp estimate as a strip stat — the
  // grade-scoped sold median from Charsi's own recorded sales, the
  // durable fix the graded view's hero note used to call out. A hidden
  // estimate shows "—" with the reason, never a number.
  const compMedian = input.comp?.medianCents ?? null;
  const compMarket = compMedian != null ? show(compMedian / 100, "USD") : null;
  let compMarketNote: string | null = null;
  if (input.comp) {
    if (input.comp.estimateHidden) compMarketNote = "Sales disagree — no comp estimate";
    else if (compMedian != null)
      compMarketNote = `${input.comp.saleCount} recorded sale${input.comp.saleCount === 1 ? "" : "s"} · median${input.comp.thinMarket ? " · thin market" : ""}`;
  }
  const summary: FeedSummary | null =
    liveGroup || summaryMarket || summarySold7 != null || summaryMarketNote != null || compMarket != null || compMarketNote != null
      ? {
          label: viewLabel,
          liveRange,
          liveCount: liveGroup ? liveGroup.prices.length : null,
          market: summaryMarket ? show(summaryMarket.amount, summaryMarket.currency) : null,
          marketNote: summaryMarketNote,
          marketSource: summaryMarketSource,
          marketWhen: summaryMarketWhen,
          soldAvg7: summarySold7 != null ? show(summarySold7, "EUR") : null,
          soldAvg7Note: summarySold7Note,
          compMarket,
          compMarketNote,
        }
      : null;
  return { ended, live, reference, more, notice, empty, summary };
}
