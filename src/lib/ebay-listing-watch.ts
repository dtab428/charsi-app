import { getCatalog, type IndexedCatalog } from "./catalog";
import { addFavorite, defaultWatchStore, favoriteLabel, parseMaxPrice, type WatchStore } from "./discord-watch";
import { cleanEbayTitle, fetchEbayItem, parseEbayItem, parseEbayItemUrl, type EbayItem } from "./ebay-import";
import { listingMatchesNumber } from "./listing-match";
import { printSlugFor, type ImportMatch } from "./reddit-import";
import { resolveText } from "./resolve";
import { affiliateUrl } from "./links";
import { money } from "./format";
import { emitNotification, type EmitInput, type EmitResult } from "./notifications";
import type { GradeAsk } from "./listing-match";

/**
 * eBay listing watch (Dec 25, 2026 — Dan's voice ask): transcribe
 * Muse's auction-watch service into the Charsi bot. A user shares an
 * eBay auction link + their max bid; the bot watches that ONE listing
 * (a listing-level favorite, distinct from the card watch, which is
 * open-ended and lives on the wishlist) and DMs them before it ends,
 * when the current bid passes their max, and the result when it ends.
 * The watch auto-closes at end; the row stays as history.
 *
 * Hard constraints, in the code, not just the docs: never bid, never
 * place offers — this module has no bid path at all, only reads.
 * eBay masks bidder identities on public pages, so the public tier
 * can only INFER winning/losing from the current bid vs. the user's
 * stated max — the copy says so ("above your max", never "you've
 * been outbid" as a fact). The connected tier (follow-on slice) plugs
 * the real signal in through the BidStatusProvider seam below.
 *
 * Fetching is the sanctioned Browse API (fetchEbayItem), never a
 * page scrape — eBay's User Agreement bans automated extraction and
 * the site's bot walls would refuse a server-side page fetch anyway.
 * Polling rides the existing 15-minute favorites-alerts cron (no new
 * schedule — the Vercel Hobby cap is already exceeded), at most 10
 * watches a run, ending-soonest first, with a circuit breaker on
 * HTTP 429/403.
 */

export type ListingWatchStatus = "active" | "ended" | "cancelled";

export type ListingWatch = {
  id: string;
  userId: string;
  ebayItemId: string;
  listingUrl: string;
  title: string;
  imageUrl: string | null;
  listedAt: string | null;
  endsAt: string | null;
  currentPriceCents: number | null;
  currency: string;
  bidCount: number | null;
  cardId: string | null;
  cardName: string | null;
  printSlug: string | null;
  gradeCompany: string | null;
  grade: string | null;
  maxBidCents: number | null;
  status: ListingWatchStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  notified1h: boolean;
  notified15m: boolean;
  notified5m: boolean;
  notifiedPassedMax: boolean;
  notifiedEnded: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
};

export type NewListingWatch = Omit<
  ListingWatch,
  "id" | "status" | "lastCheckedAt" | "lastError" | "consecutiveFailures" | "notified1h" | "notified15m" | "notified5m" | "notifiedPassedMax" | "notifiedEnded" | "createdAt" | "updatedAt" | "closedAt"
>;

/** The watch store, behind an interface so tests inject a fake. The DB implementation degrades to []/null when migration 054 is not applied yet. */
export type ListingWatchStore = {
  listActive: (limit: number) => Promise<ListingWatch[]>;
  listForUser: (userId: string) => Promise<ListingWatch[]>;
  getActive: (userId: string, ebayItemId: string) => Promise<ListingWatch | null>;
  create: (row: NewListingWatch) => Promise<ListingWatch | null>;
  update: (id: string, patch: Partial<ListingWatch>) => Promise<ListingWatch | null>;
};

// ---------------------------------------------------------------------------
// Bid-status provider seam (the connected-eBay tier plugs in here)
// ---------------------------------------------------------------------------

/** One live bid on the connected account — the suggestion flow's input. The public tier has no bids to list, so it returns []. */
export type LiveBid = {
  ebayItemId: string;
  title: string;
  currentBidCents: number | null;
  endsAt: string | null;
  isHighBidder: boolean | null;
  imageUrl: string | null;
};

export type BidStatus = {
  /** "public" = inferred from the listing page; "connected" = the user's own eBay account. */
  source: "public" | "connected";
  currentBidCents: number | null;
  bidCount: number | null;
  endsAt: string | null;
  ended: boolean;
  /** Null on the public tier: unknowable — eBay masks bidder identities. */
  isHighBidder: boolean | null;
  /** Null when unknowable (no max given, or the provider cannot tell). Public: derived — current bid > the user's stated max. */
  outbid: boolean | null;
  /** The fetch failure in plain words, when the listing could not be read. Null on success. */
  fetchError: string | null;
};

export type BidStatusProvider = {
  kind: "public" | "connected";
  getBidStatus: (userId: string, watch: ListingWatch) => Promise<BidStatus>;
  /** Live bids on the account, for suggestions. Optional — the public tier has none. */
  listLiveBids?: (userId: string) => Promise<LiveBid[]>;
};

/** The ended-or-removed signal, from fetchEbayItem's own plain-worded error. */
export function isListingEndedError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("ended or was removed");
}

/** The circuit-breaker signal: eBay is rate-limiting or walling us — stop the whole poll pass, do not hammer. */
export function isEbayWallError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /HTTP 429/.test(error.message) || /HTTP 403/.test(error.message);
}

/**
 * Public inference (tier 1): one Browse API getItem per check. Ended
 * is a 404 ("ended or was removed") or an end time in the past.
 * isHighBidder is ALWAYS null — the public page cannot say who holds
 * the high bid. outbid is derived only when the user gave a max.
 */
export async function getPublicBidStatus(
  _userId: string,
  watch: ListingWatch,
  fetchItem: (id: string) => Promise<EbayItem> = fetchEbayItem,
): Promise<BidStatus> {
  let item: EbayItem;
  try {
    item = await fetchItem(watch.ebayItemId);
  } catch (error) {
    if (isListingEndedError(error)) {
      return {
        source: "public",
        currentBidCents: watch.currentPriceCents,
        bidCount: watch.bidCount,
        endsAt: watch.endsAt,
        ended: true,
        isHighBidder: null,
        outbid: null,
        fetchError: null,
      };
    }
    return {
      source: "public",
      currentBidCents: watch.currentPriceCents,
      bidCount: watch.bidCount,
      endsAt: watch.endsAt,
      ended: watch.endsAt != null && Date.parse(watch.endsAt) <= Date.now(),
      isHighBidder: null,
      outbid: null,
      fetchError: error instanceof Error ? error.message : "eBay didn’t answer.",
    };
  }
  const currentBidCents =
    item.currentBidPrice != null ? Math.round(Number(item.currentBidPrice.value) * 100) : null;
  const endsAt = item.itemEndDate;
  const ended = endsAt != null && Date.parse(endsAt) <= Date.now();
  return {
    source: "public",
    currentBidCents,
    bidCount: item.bidCount,
    endsAt,
    ended,
    isHighBidder: null,
    outbid:
      watch.maxBidCents != null && currentBidCents != null ? currentBidCents > watch.maxBidCents : null,
    fetchError: null,
  };
}

export const publicBidStatusProvider: BidStatusProvider = {
  kind: "public",
  getBidStatus: (userId, watch) => getPublicBidStatus(userId, watch),
  listLiveBids: async () => [],
};

// ---------------------------------------------------------------------------
// Alert decisions (pure)
// ---------------------------------------------------------------------------

export type WatchAlertKind = "ends-1h" | "ends-15m" | "ends-5m" | "passed-max" | "ended";

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/**
 * Pure: which alerts fire for this watch right now, in send order.
 * Ended wins outright (one alert, then the watch closes). Otherwise
 * the time alerts fire once each as the end approaches, and
 * passed-max fires once when the current bid crosses the user's max.
 * The 5-minute threshold is opportunistic — a 15-minute poll cannot
 * guarantee to land inside a 5-minute window; 1h/15m are the
 * guaranteed ones.
 */
export function decideWatchAlerts(watch: ListingWatch, status: BidStatus, now: Date): WatchAlertKind[] {
  if (status.ended) return watch.notifiedEnded ? [] : ["ended"];
  const alerts: WatchAlertKind[] = [];
  const endsAt = status.endsAt ?? watch.endsAt;
  if (endsAt) {
    const msLeft = Date.parse(endsAt) - now.getTime();
    if (msLeft <= 0) return watch.notifiedEnded ? [] : ["ended"];
    if (msLeft <= HOUR_MS && !watch.notified1h) alerts.push("ends-1h");
    if (msLeft <= 15 * MINUTE_MS && !watch.notified15m) alerts.push("ends-15m");
    if (msLeft <= 5 * MINUTE_MS && !watch.notified5m) alerts.push("ends-5m");
  }
  if (status.outbid === true && !watch.notifiedPassedMax) alerts.push("passed-max");
  return alerts;
}

/** The flag a fired alert sets, so it never fires twice. */
export function notifiedFlagFor(kind: WatchAlertKind): keyof Pick<ListingWatch, "notified1h" | "notified15m" | "notified5m" | "notifiedPassedMax" | "notifiedEnded"> {
  switch (kind) {
    case "ends-1h":
      return "notified1h";
    case "ends-15m":
      return "notified15m";
    case "ends-5m":
      return "notified5m";
    case "passed-max":
      return "notifiedPassedMax";
    case "ended":
      return "notifiedEnded";
  }
}

/** Pure: the short label for a watch — the catalog card name when the listing resolved, else a shortened eBay title. */
export function watchLabel(watch: Pick<ListingWatch, "cardName" | "title">): string {
  if (watch.cardName?.trim()) return watch.cardName.trim();
  const title = watch.title.trim();
  return title.length > 60 ? `${title.slice(0, 57).trimEnd()}…` : title;
}

function dollars(cents: number | null | undefined): string {
  return cents == null ? "—" : money(cents / 100, "USD");
}

/**
 * Pure: the DM/bell copy for one alert. The public tier never claims
 * the user has been outbid as a fact — "the current bid is now above
 * your max" is what the listing shows. Only the connected tier (whose
 * outbid is a real eBay signal) may say "you've been outbid", and it
 * does so only when status.outbid came from the connected provider.
 * The ended copy is hedged the same way: ended above the max means
 * the user did not win; ended at or below it means they MAY have won
 * — the bot cannot see whose bid held it.
 */
export function watchAlertCopy(
  kind: WatchAlertKind,
  watch: ListingWatch,
  status: BidStatus,
): { title: string; body: string } {
  const label = watchLabel(watch);
  const current = dollars(status.currentBidCents ?? watch.currentPriceCents);
  const max = dollars(watch.maxBidCents);
  switch (kind) {
    case "ends-1h":
      return {
        title: `Ending in under an hour — ${label}`,
        body: `Your watch on ${label} ends in under an hour. Current bid ${current}${watch.maxBidCents != null ? `, your max is ${max}` : ""}.`,
      };
    case "ends-15m":
      return {
        title: `Ending in 15 minutes — ${label}`,
        body: `Your watch on ${label} ends in 15 minutes. Current bid ${current}${watch.maxBidCents != null ? `, your max is ${max}` : ""}.`,
      };
    case "ends-5m":
      return {
        title: `Ending in 5 minutes — ${label}`,
        body: `Your watch on ${label} ends in 5 minutes. Current bid ${current}${watch.maxBidCents != null ? `, your max is ${max}` : ""}.`,
      };
    case "passed-max": {
      const outbidLine =
        status.source === "connected" && status.outbid === true
          ? `You've been outbid on ${label} — the current bid is ${current}, above your max of ${max}.`
          : `The current bid on ${label} is now ${current} — above your max of ${max}. The listing's passed you unless you raise your max on eBay.`;
      return { title: `Passed your max — ${label}`, body: outbidLine };
    }
    case "ended": {
      const final = status.currentBidCents ?? watch.currentPriceCents;
      if (final == null) {
        return {
          title: `Ended — ${label}`,
          body: `Your watch on ${label} ended and eBay didn't return a final price. The watch is closed; the card stays on your wishlist.`,
        };
      }
      if (watch.maxBidCents != null && final > watch.maxBidCents) {
        return {
          title: `Ended — ${label}`,
          body: `Your watch on ${label} ended at ${dollars(final)} — above your max of ${max}, so this one got away. The watch is closed; the card stays on your wishlist.`,
        };
      }
      if (watch.maxBidCents != null) {
        return {
          title: `Ended — ${label}`,
          body: `Your watch on ${label} ended at ${dollars(final)} — under your max of ${max}. If your bid was in, you may have won it — check eBay to confirm. The watch is closed; the card stays on your wishlist.`,
        };
      }
      return {
        title: `Ended — ${label}`,
        body: `Your watch on ${label} ended at ${dollars(final)}. The watch is closed; the card stays on your wishlist.`,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Suggestion ranking (pure — the connector slice wires it to live data)
// ---------------------------------------------------------------------------

export type WatchSuggestion = {
  ebayItemId: string;
  title: string;
  endsAt: string | null;
  /** Actively bidding beats merely favorited. */
  isBidding: boolean;
  isFavorited: boolean;
  /** Matches a card the user already watches or wishlists — the taste signal. */
  matchesWatchedCard: boolean;
  /** ms since epoch of the user's last interaction with it, null when never. */
  lastInteractedAt: number | null;
  imageUrl: string | null;
};

/** How many suggestions show before the rest sit behind "show more". */
export const WATCH_SUGGESTION_TOP_N = 5;

/**
 * Pure: rank suggestion candidates by likelihood the user actually
 * wants the bot watching it — actively bidding first, then ending
 * soonest, then matching a card they already watch/wishlist, then
 * most recently interacted with. No end time sorts last. Manual link
 * entry stays the primary path; this only orders the convenience list.
 */
export function rankWatchSuggestions(
  candidates: WatchSuggestion[],
  topN: number = WATCH_SUGGESTION_TOP_N,
): { top: WatchSuggestion[]; more: WatchSuggestion[] } {
  const sorted = [...candidates].sort((a, b) => {
    if (a.isBidding !== b.isBidding) return a.isBidding ? -1 : 1;
    const aEnd = a.endsAt ? Date.parse(a.endsAt) : Number.POSITIVE_INFINITY;
    const bEnd = b.endsAt ? Date.parse(b.endsAt) : Number.POSITIVE_INFINITY;
    if (aEnd !== bEnd) return aEnd - bEnd;
    if (a.matchesWatchedCard !== b.matchesWatchedCard) return a.matchesWatchedCard ? -1 : 1;
    const aSeen = a.lastInteractedAt ?? Number.NEGATIVE_INFINITY;
    const bSeen = b.lastInteractedAt ?? Number.NEGATIVE_INFINITY;
    if (aSeen !== bSeen) return bSeen - aSeen;
    return a.title.localeCompare(b.title);
  });
  return { top: sorted.slice(0, topN), more: sorted.slice(topN) };
}

// ---------------------------------------------------------------------------
// Preview + create (shared by the bot, the NL path, and the web UI)
// ---------------------------------------------------------------------------

export type ExtractedListing = {
  itemId: string;
  title: string;
  imageUrl: string | null;
  listedAt: string | null;
  endsAt: string | null;
  currentPriceCents: number | null;
  currency: string;
  bidCount: number | null;
  isAuction: boolean;
  cardId: string | null;
  cardName: string | null;
  printSlug: string | null;
  gradeCompany: string | null;
  grade: string | null;
  /** Plain-worded notes from the parse (multi-card title, grade read from specifics, …). */
  note: string;
};

export type ListingPreview = { ok: true; listing: ExtractedListing } | { ok: false; error: string };

/**
 * Pull one eBay listing and show exactly what was extracted — title,
 * price, end time, matched card. This is the "what the bot pulled"
 * step the UX rule requires: the caller shows this before anything
 * is saved, and on failure shows `error` (the SPECIFIC reason) with
 * a retry. Never throws for a bad link or a dead listing.
 */
export async function previewEbayListing(
  link: string,
  deps: { fetchItem?: (id: string) => Promise<EbayItem>; catalog?: IndexedCatalog } = {},
): Promise<ListingPreview> {
  const itemId = parseEbayItemUrl(link);
  if (!itemId) return { ok: false, error: "That doesn't look like an eBay listing link — paste the full ebay.com/itm/… link." };
  let item: EbayItem;
  try {
    item = await (deps.fetchItem ?? fetchEbayItem)(itemId);
  } catch (error) {
    // Only the app-key failure means eBay is not connected here —
    // every other failure (ended listing, timeout, wall) is passed
    // through in its own plain words, never swallowed by this branch.
    if (error instanceof Error && error.message.includes("didn't accept the application key")) {
      return { ok: false, error: "eBay isn't connected on Charsi yet, so I can't pull that listing right now. Try again in a bit." };
    }
    return { ok: false, error: error instanceof Error ? error.message : "eBay didn’t answer." };
  }
  const catalog = deps.catalog ?? getCatalog();
  const parsed = parseEbayItem(catalog, item);
  // The import's 0.72 confidence bar drops clean matches whose
  // title carries extra words ("Rayquaza C LV.X DP47 Promo 2009"
  // resolves to dpp-DP47 at 0.45 — the card IS right, the title is
  // just noisy). For a watch the cost of a wrong card match is low
  // (a reversible wishlist entry; the listing watch itself is keyed
  // by item id and works regardless), so fall back to the resolver's
  // top pick when the title carries that card's number — the number
  // is the precision layer, and a numberless title never matches
  // here. The import's own bar is untouched.
  let first = parsed.matches[0] ?? null;
  if (!first) {
    const cleaned = cleanEbayTitle(item.title);
    let resolved: ReturnType<typeof resolveText> = [];
    try {
      resolved = resolveText(catalog, cleaned);
    } catch {
      resolved = [];
    }
    const pick = resolved.find(
      (entry) =>
        entry.card != null &&
        (entry.status === "matched" || listingMatchesNumber(cleaned, entry.card.number, entry.card.printedTotal)),
    );
    if (pick?.card) {
      const grading = pick.grading;
      first = {
        cardId: pick.card.id,
        name: pick.card.name,
        setName: pick.card.setName,
        number: pick.card.number,
        printedTotal: pick.card.printedTotal,
        printSlug: printSlugFor(pick),
        kind: grading?.grade != null ? "graded" : "raw",
        company: grading?.company ?? null,
        grade: grading?.grade ?? null,
      } satisfies ImportMatch;
    }
  }
  return {
    ok: true,
    listing: {
      itemId,
      title: item.title,
      imageUrl: item.imageUrl,
      listedAt: item.itemCreationDate,
      endsAt: item.itemEndDate,
      currentPriceCents: parsed.priceCents,
      currency: parsed.currency,
      bidCount: item.bidCount,
      isAuction: parsed.isAuction,
      cardId: first?.cardId ?? null,
      cardName: first?.name ?? null,
      printSlug: first?.printSlug ?? null,
      gradeCompany: first?.company ?? null,
      grade: first?.grade ?? null,
      note: parsed.note,
    },
  };
}

export type CardWatchAdded = { added: boolean; already: boolean; label: string };

export type CreateListingWatchResult =
  | {
      ok: true;
      watch: ListingWatch;
      already: boolean;
      listing: ExtractedListing;
      cardWatch: CardWatchAdded | null;
      note: string | null;
    }
  | {
      ok: true;
      watch: null;
      notAuction: true;
      listing: ExtractedListing;
      cardWatch: CardWatchAdded | null;
      note: string;
    }
  | { ok: false; error: string };

export type CreateListingWatchDeps = {
  store: ListingWatchStore;
  watchStore?: WatchStore;
  fetchItem?: (id: string) => Promise<EbayItem>;
  catalog?: IndexedCatalog;
};

/**
 * Create a listing watch: pull the listing, resolve the card, add
 * the card to the user's wishlist (grade-scoped when the listing
 * states a grade, else raw — this is the taste signal the suggestion
 * ranking reads), and save the watch. Re-watching the same listing
 * updates the max instead of doubling the row.
 *
 * A Buy It Now listing has no ending to watch, so no watch is saved
 * — the card still lands on the wishlist and the reply says so
 * instead of pretending to watch it. A listing whose title names no
 * card still gets watched (the watch does not need a card); only the
 * card-watch step is skipped, with a note.
 */
export async function createListingWatch(
  userId: string,
  input: {
    /** The eBay listing link, as pasted by the user — or itemId when the caller already has the id (the future Chrome extension sits on the listing page and sends the id directly). Exactly one of the two is required. */
    link?: string;
    itemId?: string;
    maxBidCents: number | null;
  },
  deps: CreateListingWatchDeps,
): Promise<CreateListingWatchResult> {
  const link = input.link?.trim() || (input.itemId?.trim() ? `https://www.ebay.com/itm/${input.itemId.trim()}` : "");
  if (!link) {
    return { ok: false, error: "Give me the eBay listing link — I can't watch a listing without it." };
  }
  const preview = await previewEbayListing(link, { fetchItem: deps.fetchItem, catalog: deps.catalog });
  if (!preview.ok) return { ok: false, error: preview.error };
  const listing = preview.listing;

  let cardWatch: CardWatchAdded | null = null;
  if (listing.cardId) {
    const grade: GradeAsk | "raw" | null =
      listing.gradeCompany && listing.grade ? { company: listing.gradeCompany, grade: listing.grade } : "raw";
    try {
      const store = deps.watchStore ?? defaultWatchStore;
      const added = await addFavorite(store, userId, listing.cardId, grade, null);
      cardWatch = {
        added: added.added,
        already: added.already,
        label: favoriteLabel(listing.cardName ?? listing.cardId, grade, null),
      };
    } catch {
      // The listing watch is the point — a wishlist write that fails
      // never blocks it; the note says so.
      cardWatch = null;
    }
  }

  if (!listing.isAuction) {
    return {
      ok: true,
      watch: null,
      notAuction: true,
      listing,
      cardWatch,
      note: "That's a Buy It Now listing, so there's no ending to watch — I added the card to your wishlist instead.",
    };
  }

  const existing = await deps.store.getActive(userId, listing.itemId);
  if (existing) {
    if (input.maxBidCents !== existing.maxBidCents) {
      const updated = await deps.store.update(existing.id, { maxBidCents: input.maxBidCents });
      if (updated) return { ok: true, watch: updated, already: true, listing, cardWatch, note: null };
    }
    return { ok: true, watch: existing, already: true, listing, cardWatch, note: null };
  }

  const created = await deps.store.create({
    userId,
    ebayItemId: listing.itemId,
    listingUrl: affiliateUrl(`https://www.ebay.com/itm/${listing.itemId}`),
    title: listing.title,
    imageUrl: listing.imageUrl,
    listedAt: listing.listedAt,
    endsAt: listing.endsAt,
    currentPriceCents: listing.currentPriceCents,
    currency: listing.currency,
    bidCount: listing.bidCount,
    cardId: listing.cardId,
    cardName: listing.cardName,
    printSlug: listing.printSlug,
    gradeCompany: listing.gradeCompany,
    grade: listing.grade,
    maxBidCents: input.maxBidCents,
  });
  if (!created) {
    return { ok: false, error: "I couldn't save that watch yet — the listing-watches table still needs migration 054. Ask Dan to paste it into Neon, then try again." };
  }
  return { ok: true, watch: created, already: false, listing, cardWatch, note: listing.cardId ? null : "The title doesn't name one card clearly, so no card watch was added — the listing watch is still on." };
}

/** One reply text for every createListingWatch outcome — the slash handler and the natural-language formatter both use it, so the bot says the same thing either way. */
export function listingWatchReplyText(result: CreateListingWatchResult, maxBidCents: number | null): string {
  if (!result.ok) return result.error;
  if ("notAuction" in result) {
    const lines = [result.note, `“${result.listing.title}”`];
    if (result.listing.cardName) {
      lines.push(
        `Matched card: ${result.listing.cardName}${result.listing.gradeCompany && result.listing.grade ? ` · ${result.listing.gradeCompany} ${result.listing.grade}` : ""}`,
      );
    }
    if (result.cardWatch) lines.push(`Also on your wishlist now: ${result.cardWatch.label}.`);
    return lines.join("\n");
  }
  return listingWatchConfirmation({ ...result.listing, maxBidCents }, result.already, result.cardWatch);
}

/** Pure: the confirmation for a created listing watch — the extracted details, so the user sees what the bot pulled. */
export function listingWatchConfirmation(
  result: ExtractedListing & { maxBidCents: number | null },
  already: boolean,
  cardWatch: CardWatchAdded | null,
): string {
  const lines = [
    already ? "You're already watching this listing — I updated your max." : "Watching this listing.",
    `“${result.title}”`,
    `Current bid ${dollars(result.currentPriceCents)}${result.bidCount != null ? ` · ${result.bidCount} bid${result.bidCount === 1 ? "" : "s"}` : ""}`,
    result.endsAt ? `Ends ${new Date(result.endsAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "No end time on the listing.",
    result.cardName ? `Matched card: ${result.cardName}${result.gradeCompany && result.grade ? ` · ${result.gradeCompany} ${result.grade}` : ""}` : "No card matched from the title.",
    result.maxBidCents != null ? `Your max: ${dollars(result.maxBidCents)}` : "No max set — I'll tell you when it ends, and when the bid passes a max you set.",
  ];
  if (cardWatch) lines.push(`Also on your wishlist now: ${cardWatch.label}.`);
  lines.push("I'll DM you before it ends, if the bid passes your max, and when it ends. Stop it with /unwatch-listing.");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Natural-language intent (pure detection; the run lives in discord-nl)
// ---------------------------------------------------------------------------

const EBAY_LINK_RE = /https?:\/\/(?:www\.)?ebay\.com\/itm\/\S+/gi;
const WATCH_VERB_RE = /\b(watch|keep (?:an? )?eyes? on|keep (?:a )?watch on|track|follow|want (?:to win|this|it)|win (?:this|it|that))\b/i;

/**
 * Pure: detect "watch this eBay listing" in free text — a link plus
 * a watch/win verb or an explicit max. A bare link with no watch
 * language is NOT an intent: the user may be sharing the listing for
 * any other reason, and the bot must never auto-watch it.
 */
export function detectListingWatchIntent(text: string): {
  link: string;
  itemId: string;
  maxBidCents: number | null;
  maxError: string | null;
} | null {
  const links = text.match(EBAY_LINK_RE) ?? [];
  if (links.length === 0) return null;
  // A link pasted mid-sentence carries its trailing punctuation
  // ("watch this <link>, I want to win it") — strip it before
  // parsing, or the item id never extracts.
  const link = links[0]!.replace(/[.,;:!?)\]}>]+$/, "");
  const itemId = parseEbayItemUrl(link);
  if (!itemId) return null;
  const hasVerb = WATCH_VERB_RE.test(text);
  const maxMatch = /(?:max(?:imum)?(?: bid)?|up to|bid up to|my max is)\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text);
  if (!hasVerb && !maxMatch) return null;
  if (!maxMatch) {
    // A max phrase followed by a $ amount that isn't a number
    // ("my max is $abc") is a max the user meant to set — say so
    // instead of silently watching with no max. A bare word ("my max
    // is lots") is just vague, not a broken price.
    if (/(?:max(?:imum)?(?: bid)?|up to|bid up to|my max is)\s*\$\s*[^\d\s]/i.test(text)) {
      return { link, itemId, maxBidCents: null, maxError: "That max doesn't look like a price — try something like $500." };
    }
    return { link, itemId, maxBidCents: null, maxError: null };
  }
  const parsed = parseMaxPrice(maxMatch[1]);
  if (parsed.error) return { link, itemId, maxBidCents: null, maxError: parsed.error };
  return { link, itemId, maxBidCents: parsed.cents, maxError: null };
}

// ---------------------------------------------------------------------------
// Poller (runs inside the 15-minute favorites-alerts cron)
// ---------------------------------------------------------------------------

export type PollListingWatchesDeps = {
  store: ListingWatchStore;
  provider?: BidStatusProvider;
  notify?: (input: EmitInput) => Promise<EmitResult>;
  now?: Date;
  maxPerRun?: number;
};

export type PollListingWatchesResult = {
  checked: number;
  alerted: number;
  closed: number;
  stoppedEarly: boolean;
  error?: string;
};

/**
 * One poll pass over the active listing watches: check each (one
 * Browse API call), send the alerts the decider fires, close the
 * ones that ended. Best-effort and bounded — a missing table skips
 * quietly (migration 054 not applied yet), one bad watch never fails
 * the pass, and an eBay 429/403 stops the pass at once instead of
 * hammering a wall. Watches are checked ending-soonest first.
 */
export async function pollEbayListingWatches(deps: PollListingWatchesDeps): Promise<PollListingWatchesResult> {
  const store = deps.store;
  const provider = deps.provider ?? publicBidStatusProvider;
  const notify = deps.notify ?? ((input: EmitInput) => emitNotification(input));
  const now = deps.now ?? new Date();
  const maxPerRun = deps.maxPerRun ?? 10;
  let watches: ListingWatch[];
  try {
    watches = await store.listActive(maxPerRun);
  } catch {
    return { checked: 0, alerted: 0, closed: 0, stoppedEarly: false, error: "listing-watches table not available" };
  }
  let checked = 0;
  let alerted = 0;
  let closed = 0;
  let stoppedEarly = false;
  for (const watch of watches) {
    let status: BidStatus;
    try {
      status = await provider.getBidStatus(watch.userId, watch);
    } catch (error) {
      if (isEbayWallError(error)) {
        stoppedEarly = true;
        break;
      }
      await store
        .update(watch.id, {
          lastCheckedAt: now.toISOString(),
          lastError: error instanceof Error ? error.message : "eBay didn’t answer.",
          consecutiveFailures: watch.consecutiveFailures + 1,
        })
        .catch(() => null);
      continue;
    }
    checked += 1;
    const kinds = decideWatchAlerts(watch, status, now);
    const patch: Partial<ListingWatch> = {
      lastCheckedAt: now.toISOString(),
      lastError: status.fetchError,
      consecutiveFailures: status.fetchError ? watch.consecutiveFailures + 1 : 0,
    };
    if (status.currentBidCents != null) patch.currentPriceCents = status.currentBidCents;
    if (status.bidCount != null) patch.bidCount = status.bidCount;
    if (status.endsAt != null) patch.endsAt = status.endsAt;
    let closedNow = false;
    for (const kind of kinds) {
      const copy = watchAlertCopy(kind, watch, status);
      const result = await notify({
        userId: watch.userId,
        type: "ebay_listing_watch",
        title: copy.title,
        body: copy.body,
        link: watch.listingUrl,
        thumbnailUrl: watch.imageUrl,
        refType: "ebay_listing_watch",
        refId: `${watch.id}::${kind}`,
      }).catch(() => ({ created: false, duplicate: false, notSetup: true, delivered: { discordDm: false, email: false } }) as EmitResult);
      if (result.created || result.duplicate) {
        (patch as Record<string, boolean>)[notifiedFlagFor(kind)] = true;
        alerted += 1;
      }
      if (kind === "ended") closedNow = true;
    }
    if (closedNow || status.ended) {
      patch.status = "ended";
      patch.closedAt = now.toISOString();
      closed += 1;
    }
    await store.update(watch.id, patch).catch(() => null);
    // A fetch error with an end time already past still closes the
    // watch above (status.ended from the stale end time) — the ended
    // copy says what was last seen, hedged.
  }
  return { checked, alerted, closed, stoppedEarly };
}
