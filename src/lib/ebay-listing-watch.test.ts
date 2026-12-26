import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getCatalog } from "./catalog";
import {
  createListingWatch,
  decideWatchAlerts,
  detectListingWatchIntent,
  getPublicBidStatus,
  listingWatchConfirmation,
  pollEbayListingWatches,
  previewEbayListing,
  rankWatchSuggestions,
  watchAlertCopy,
  watchLabel,
  type BidStatus,
  type ListingWatch,
  type ListingWatchStore,
  type WatchSuggestion,
} from "./ebay-listing-watch";
import type { EbayItem } from "./ebay-import";
import type { EmitInput, EmitResult } from "./notifications";

// eBay listing watch (Dec 25, 2026): pure logic is tested here —
// alert decisions, honest copy, suggestion ranking, NL detection,
// preview/create with a fake fetch + fake store, and the poller with
// a fake provider + fake notify. Nothing here touches Neon, eBay, or
// Discord live.

const catalog = getCatalog();

function item(overrides: Partial<EbayItem> = {}): EbayItem {
  return {
    legacyItemId: "117581193435",
    title: "Rayquaza C LV.X DP47 Promo 2009 Pokemon Card PSA 8",
    seller: "seller1",
    price: null,
    currentBidPrice: { value: "1999.00", currency: "USD" },
    bidCount: 0,
    imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg",
    additionalImageUrls: [],
    condition: "Used",
    description: null,
    aspects: { "grading company": "PSA", grade: "8" },
    buyingOptions: ["AUCTION"],
    itemWebUrl: "https://www.ebay.com/itm/117581193435",
    itemEndDate: "2026-12-27T03:00:00.000Z",
    itemCreationDate: "2026-12-25T20:00:00.000Z",
    ...overrides,
  };
}

function watch(overrides: Partial<ListingWatch> = {}): ListingWatch {
  return {
    id: "watch-1",
    userId: "148966559056920577",
    ebayItemId: "117581193435",
    listingUrl: "https://www.ebay.com/itm/117581193435",
    title: "Rayquaza C LV.X DP47 Promo 2009 Pokemon Card PSA 8",
    imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg",
    listedAt: "2026-12-25T20:00:00.000Z",
    endsAt: "2026-12-27T03:00:00.000Z",
    currentPriceCents: 199900,
    currency: "USD",
    bidCount: 0,
    cardId: "dpp-DP47",
    cardName: "Rayquaza C LV.X",
    printSlug: "holo",
    gradeCompany: "PSA",
    grade: "8",
    maxBidCents: 250000,
    status: "active",
    lastCheckedAt: null,
    lastError: null,
    consecutiveFailures: 0,
    notified1h: false,
    notified15m: false,
    notified5m: false,
    notifiedPassedMax: false,
    notifiedEnded: false,
    createdAt: "2026-12-25T23:00:00.000Z",
    updatedAt: "2026-12-25T23:00:00.000Z",
    closedAt: null,
    ...overrides,
  };
}

function status(overrides: Partial<BidStatus> = {}): BidStatus {
  return {
    source: "public",
    currentBidCents: 199900,
    bidCount: 0,
    endsAt: "2026-12-27T03:00:00.000Z",
    ended: false,
    isHighBidder: null,
    outbid: false,
    fetchError: null,
    ...overrides,
  };
}

function memoryStore(initial: ListingWatch[] = []): { store: ListingWatchStore; rows: () => ListingWatch[] } {
  const rows = initial.map((row) => ({ ...row }));
  let seq = 0;
  return {
    store: {
      listActive: async (limit) => rows.filter((row) => row.status === "active").sort((a, b) => (a.endsAt ?? "").localeCompare(b.endsAt ?? "")).slice(0, limit),
      listForUser: async (userId) => rows.filter((row) => row.userId === userId),
      getActive: async (userId, ebayItemId) => rows.find((row) => row.userId === userId && row.ebayItemId === ebayItemId && row.status === "active") ?? null,
      create: async (input) => {
        const created: ListingWatch = {
          ...input,
          id: `watch-${++seq}`,
          status: "active",
          lastCheckedAt: null,
          lastError: null,
          consecutiveFailures: 0,
          notified1h: false,
          notified15m: false,
          notified5m: false,
          notifiedPassedMax: false,
          notifiedEnded: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          closedAt: null,
        };
        rows.push(created);
        return created;
      },
      update: async (id, patch) => {
        const found = rows.find((row) => row.id === id);
        if (!found) return null;
        Object.assign(found, patch, { updatedAt: new Date().toISOString() });
        return found;
      },
    },
    rows: () => rows,
  };
}

describe("decideWatchAlerts", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  it("fires the 1h alert inside the last hour, once", () => {
    const w = watch({ endsAt: "2026-12-26T12:30:00.000Z" });
    assert.deepEqual(decideWatchAlerts(w, status({ endsAt: w.endsAt }), now), ["ends-1h"]);
    assert.deepEqual(decideWatchAlerts({ ...w, notified1h: true }, status({ endsAt: w.endsAt }), now), []);
  });
  it("fires 15m and 5m together inside the last 5 minutes", () => {
    const w = watch({ endsAt: "2026-12-26T12:04:00.000Z" });
    assert.deepEqual(decideWatchAlerts(w, status({ endsAt: w.endsAt }), now), ["ends-1h", "ends-15m", "ends-5m"]);
  });
  it("fires nothing with more than an hour left", () => {
    const w = watch({ endsAt: "2026-12-26T14:00:00.000Z" });
    assert.deepEqual(decideWatchAlerts(w, status({ endsAt: w.endsAt }), now), []);
  });
  it("fires passed-max when the current bid crosses the max, once", () => {
    const w = watch({ maxBidCents: 200000 });
    assert.deepEqual(decideWatchAlerts(w, status({ currentBidCents: 210000, outbid: true }), now), ["passed-max"]);
    assert.deepEqual(decideWatchAlerts({ ...w, notifiedPassedMax: true }, status({ currentBidCents: 210000, outbid: true }), now), []);
  });
  it("never fires passed-max without a max", () => {
    const w = watch({ maxBidCents: null });
    assert.deepEqual(decideWatchAlerts(w, status({ currentBidCents: 999999, outbid: null }), now), []);
  });
  it("ended wins outright and only once", () => {
    const w = watch({ endsAt: "2026-12-26T12:30:00.000Z" });
    assert.deepEqual(decideWatchAlerts(w, status({ ended: true }), now), ["ended"]);
    assert.deepEqual(decideWatchAlerts({ ...w, notifiedEnded: true }, status({ ended: true }), now), []);
  });
  it("an end time already past reads as ended", () => {
    const w = watch({ endsAt: "2026-12-26T11:00:00.000Z" });
    assert.deepEqual(decideWatchAlerts(w, status({ endsAt: w.endsAt }), now), ["ended"]);
  });
});

describe("watchAlertCopy", () => {
  it("never claims an outbid as fact on the public tier", () => {
    const copy = watchAlertCopy("passed-max", watch(), status({ source: "public", currentBidCents: 260000, outbid: true }));
    assert.match(copy.body, /above your max/);
    assert.doesNotMatch(copy.body, /You've been outbid/);
    assert.doesNotMatch(copy.body, /you have been outbid/i);
  });
  it("says outbid plainly on the connected tier, where it is a real signal", () => {
    const copy = watchAlertCopy("passed-max", watch(), status({ source: "connected", currentBidCents: 260000, outbid: true }));
    assert.match(copy.body, /You've been outbid/);
  });
  it("hedges the ended result at or below the max", () => {
    const copy = watchAlertCopy("ended", watch({ maxBidCents: 250000 }), status({ currentBidCents: 199900, ended: true }));
    assert.match(copy.body, /you may have won it/);
    assert.match(copy.body, /check eBay to confirm/);
  });
  it("calls it plainly when the final price is above the max", () => {
    const copy = watchAlertCopy("ended", watch({ maxBidCents: 200000 }), status({ currentBidCents: 260000, ended: true }));
    assert.match(copy.body, /got away/);
    assert.doesNotMatch(copy.body, /may have won/);
  });
});

describe("watchLabel", () => {
  it("prefers the card name and shortens a long title", () => {
    assert.equal(watchLabel(watch({ cardName: "Rayquaza C LV.X" })), "Rayquaza C LV.X");
    assert.equal(watchLabel(watch({ cardName: null, title: "a".repeat(80) })), `${"a".repeat(57)}…`);
  });
});

describe("rankWatchSuggestions", () => {
  const base = (overrides: Partial<WatchSuggestion>): WatchSuggestion => ({
    ebayItemId: "1",
    title: "Card",
    endsAt: "2026-12-27T03:00:00.000Z",
    isBidding: false,
    isFavorited: true,
    matchesWatchedCard: false,
    lastInteractedAt: null,
    imageUrl: null,
    ...overrides,
  });
  it("bidding beats favorited, then ending soonest, then watched-card match, then recent", () => {
    const candidates = [
      base({ ebayItemId: "late-fav", endsAt: "2026-12-28T03:00:00.000Z" }),
      base({ ebayItemId: "bid-late", isBidding: true, endsAt: "2026-12-28T03:00:00.000Z" }),
      base({ ebayItemId: "bid-soon", isBidding: true, endsAt: "2026-12-26T03:00:00.000Z" }),
      base({ ebayItemId: "match", endsAt: "2026-12-27T03:00:00.000Z", matchesWatchedCard: true }),
      base({ ebayItemId: "recent", endsAt: "2026-12-27T03:00:00.000Z", lastInteractedAt: 999 }),
    ];
    const { top } = rankWatchSuggestions(candidates, 5);
    assert.deepEqual(top.map((c) => c.ebayItemId), ["bid-soon", "bid-late", "match", "recent", "late-fav"]);
  });
  it("splits the top few from the rest behind show-more", () => {
    const candidates = Array.from({ length: 8 }, (_, i) => base({ ebayItemId: `${i}`, endsAt: `2026-12-2${i}T03:00:00.000Z` }));
    const { top, more } = rankWatchSuggestions(candidates);
    assert.equal(top.length, 5);
    assert.equal(more.length, 3);
  });
  it("no end time sorts last", () => {
    const candidates = [base({ ebayItemId: "no-end", endsAt: null }), base({ ebayItemId: "ends", endsAt: "2026-12-27T03:00:00.000Z" })];
    assert.equal(rankWatchSuggestions(candidates, 5).top[0]?.ebayItemId, "ends");
  });
});

describe("detectListingWatchIntent", () => {
  const link = "https://www.ebay.com/itm/117581193435";
  it("detects link + watch verb + max", () => {
    const found = detectListingWatchIntent(`watch this, I want to win it, my max is $500 ${link}`);
    assert.equal(found?.itemId, "117581193435");
    assert.equal(found?.maxBidCents, 50000);
  });
  it("detects link + max alone", () => {
    const found = detectListingWatchIntent(`${link} my max is $1,200`);
    assert.equal(found?.maxBidCents, 120000);
  });
  it("ignores a bare link with no watch language", () => {
    assert.equal(detectListingWatchIntent(`check out this card ${link}`), null);
  });
  it("ignores non-eBay links", () => {
    assert.equal(detectListingWatchIntent("watch this https://example.com/itm/117581193435 my max is $500"), null);
  });
  it("reports an unparseable max instead of guessing", () => {
    const found = detectListingWatchIntent(`watch this ${link} my max is lots`);
    assert.equal(found?.maxBidCents, null);
    assert.equal(found?.maxError, null);
  });
});

describe("previewEbayListing", () => {
  it("extracts title, price, end time, and the matched card", async () => {
    const preview = await previewEbayListing("https://www.ebay.com/itm/117581193435", {
      fetchItem: async () => item(),
      catalog,
    });
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.listing.isAuction, true);
    assert.equal(preview.listing.currentPriceCents, 199900);
    assert.equal(preview.listing.endsAt, "2026-12-27T03:00:00.000Z");
    assert.equal(preview.listing.cardId, "dpp-DP47");
  });
  it("reads a Buy It Now listing as not an auction", async () => {
    const preview = await previewEbayListing("https://www.ebay.com/itm/117581193435", {
      fetchItem: async () => item({ price: { value: "300.00", currency: "USD" }, currentBidPrice: null, buyingOptions: ["FIXED_PRICE"] }),
      catalog,
    });
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.listing.isAuction, false);
  });
  it("rejects a non-eBay link with the specific reason", async () => {
    const preview = await previewEbayListing("https://example.com/itm/117581193435", { catalog });
    assert.equal(preview.ok, false);
    if (preview.ok) return;
    assert.match(preview.error, /doesn't look like an eBay listing link/);
  });
  it("passes the ended error through in plain words", async () => {
    const preview = await previewEbayListing("https://www.ebay.com/itm/117581193435", {
      fetchItem: async () => {
        throw new Error("That eBay listing ended or was removed — eBay only returns live listings.");
      },
      catalog,
    });
    assert.equal(preview.ok, false);
    if (preview.ok) return;
    assert.match(preview.error, /ended or was removed/);
  });
});

describe("createListingWatch", () => {
  const link = "https://www.ebay.com/itm/117581193435";
  it("creates the watch and the card watch for a resolved auction", async () => {
    const { store } = memoryStore();
    const result = await createListingWatch("148966559056920577", { link, maxBidCents: 250000 }, {
      store,
      fetchItem: async () => item(),
      catalog,
      watchStore: {
        list: async () => [],
        add: async () => [],
        remove: async () => [],
      },
    });
    assert.equal(result.ok, true);
    if (!result.ok || !result.watch) return;
    assert.equal(result.watch.ebayItemId, "117581193435");
    assert.equal(result.watch.maxBidCents, 250000);
    assert.equal(result.watch.cardId, "dpp-DP47");
  });
  it("saves no watch for Buy It Now, but says the card went on the wishlist", async () => {
    const { store, rows } = memoryStore();
    const result = await createListingWatch("148966559056920577", { link, maxBidCents: null }, {
      store,
      fetchItem: async () => item({ price: { value: "300.00", currency: "USD" }, currentBidPrice: null, buyingOptions: ["FIXED_PRICE"] }),
      catalog,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.watch, null);
    assert.equal("notAuction" in result && result.notAuction, true);
    assert.equal(rows().length, 0);
  });
  it("re-watching updates the max instead of doubling the row", async () => {
    const { store, rows } = memoryStore([watch({ maxBidCents: 200000 })]);
    const result = await createListingWatch("148966559056920577", { link, maxBidCents: 250000 }, {
      store,
      fetchItem: async () => item(),
      catalog,
    });
    assert.equal(result.ok, true);
    if (!result.ok || !result.watch) return;
    assert.equal(result.already, true);
    assert.equal(result.watch.maxBidCents, 250000);
    assert.equal(rows().length, 1);
  });
  it("still watches a listing whose title names no card, with a note", async () => {
    const { store } = memoryStore();
    const result = await createListingWatch("148966559056920577", { link, maxBidCents: null }, {
      store,
      fetchItem: async () => item({ title: "Mystery lot of old cards, untested", aspects: {} }),
      catalog,
    });
    assert.equal(result.ok, true);
    if (!result.ok || !result.watch) return;
    assert.equal(result.watch.cardId, null);
    assert.match(result.note ?? "", /doesn't name one card clearly/);
  });
});

describe("listingWatchConfirmation", () => {
  it("shows what was pulled: title, bid, end, matched card, max", () => {
    const text = listingWatchConfirmation(
      {
        itemId: "117581193435",
        title: "Rayquaza C LV.X DP47 Promo 2009 Pokemon Card PSA 8",
        imageUrl: null,
        listedAt: "2026-12-25T20:00:00.000Z",
        endsAt: "2026-12-27T03:00:00.000Z",
        currentPriceCents: 199900,
        currency: "USD",
        bidCount: 2,
        isAuction: true,
        cardId: "dpp-DP47",
        cardName: "Rayquaza C LV.X",
        printSlug: "holo",
        gradeCompany: "PSA",
        grade: "8",
        note: "",
        maxBidCents: 250000,
      },
      false,
      null,
    );
    assert.match(text, /Rayquaza C LV\.X DP47 Promo/);
    assert.match(text, /\$1,999/);
    assert.match(text, /2 bids/);
    assert.match(text, /Matched card: Rayquaza C LV\.X/);
    assert.match(text, /Your max: \$2,500/);
  });
});

describe("getPublicBidStatus", () => {
  it("reads the current bid and end time from the listing", async () => {
    const found = await getPublicBidStatus("u1", watch(), async () => item());
    assert.equal(found.source, "public");
    assert.equal(found.currentBidCents, 199900);
    assert.equal(found.isHighBidder, null);
    assert.equal(found.outbid, false);
  });
  it("derives outbid from the max, never claims to know the bidder", async () => {
    const found = await getPublicBidStatus("u1", watch({ maxBidCents: 100000 }), async () => item());
    assert.equal(found.outbid, true);
    assert.equal(found.isHighBidder, null);
  });
  it("reads an ended listing as ended", async () => {
    const found = await getPublicBidStatus("u1", watch(), async () => {
      throw new Error("That eBay listing ended or was removed — eBay only returns live listings.");
    });
    assert.equal(found.ended, true);
    assert.equal(found.fetchError, null);
  });
  it("keeps a transient failure as a fetch error, not an ending", async () => {
    const found = await getPublicBidStatus("u1", watch(), async () => {
      throw new Error("eBay didn’t answer in time.");
    });
    assert.equal(found.ended, false);
    assert.match(found.fetchError ?? "", /didn’t answer/);
  });
});

describe("pollEbayListingWatches", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  it("sends the 1h alert once and marks it, via the notifier", async () => {
    const { store, rows } = memoryStore([watch({ endsAt: "2026-12-26T12:30:00.000Z" })]);
    const sent: EmitInput[] = [];
    const result = await pollEbayListingWatches({
      store,
      provider: {
        kind: "public",
        getBidStatus: async () => status({ endsAt: "2026-12-26T12:30:00.000Z" }),
      },
      notify: async (input) => {
        sent.push(input);
        return { created: true, delivered: { discordDm: true, email: false } } as EmitResult;
      },
      now,
    });
    assert.equal(result.checked, 1);
    assert.equal(result.alerted, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.type, "ebay_listing_watch");
    assert.match(sent[0]?.link ?? "", /ebay\.com\/itm\/117581193435/);
    assert.equal(rows()[0]?.notified1h, true);
  });
  it("closes the watch and sends the ended result", async () => {
    const { store, rows } = memoryStore([watch()]);
    const sent: EmitInput[] = [];
    const result = await pollEbayListingWatches({
      store,
      provider: { kind: "public", getBidStatus: async () => status({ ended: true, currentBidCents: 210000 }) },
      notify: async (input) => {
        sent.push(input);
        return { created: true, delivered: { discordDm: true, email: false } } as EmitResult;
      },
      now,
    });
    assert.equal(result.closed, 1);
    assert.equal(rows()[0]?.status, "ended");
    assert.equal(sent[0]?.type, "ebay_listing_watch");
  });
  it("stops the pass at once on an eBay wall error", async () => {
    const { store } = memoryStore([watch(), watch({ id: "watch-2", ebayItemId: "999" })]);
    let calls = 0;
    const result = await pollEbayListingWatches({
      store,
      provider: {
        kind: "public",
        getBidStatus: async () => {
          calls += 1;
          throw new Error("eBay didn’t return that listing (HTTP 429).");
        },
      },
      notify: async () => ({ created: false, delivered: { discordDm: false, email: false } }) as EmitResult,
      now,
    });
    assert.equal(calls, 1);
    assert.equal(result.stoppedEarly, true);
    assert.equal(result.checked, 0);
  });
  it("records a transient failure and moves on", async () => {
    const { store, rows } = memoryStore([watch()]);
    const result = await pollEbayListingWatches({
      store,
      provider: {
        kind: "public",
        getBidStatus: async () => {
          throw new Error("eBay didn’t answer in time.");
        },
      },
      notify: async () => ({ created: false, delivered: { discordDm: false, email: false } }) as EmitResult,
      now,
    });
    assert.equal(result.checked, 0);
    assert.equal(rows()[0]?.consecutiveFailures, 1);
    assert.match(rows()[0]?.lastError ?? "", /didn’t answer/);
  });
});

describe("createListingWatch — extension seam (Dec 25 ~11:18pm)", () => {
  it("accepts a bare item id and builds the link from it", async () => {
    const { store, rows } = memoryStore();
    const result = await createListingWatch("148966559056920577", { itemId: "117581193435", maxBidCents: 250000 }, {
      store,
      fetchItem: async () => item(),
      watchStore: { add: async () => [], list: async () => [] },
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.watch?.ebayItemId, "117581193435");
    assert.equal(result.watch?.listingUrl, "https://www.ebay.com/itm/117581193435");
    assert.equal(rows().length, 1);
  });

  it("re-watching returns the existing watch with already: true, never a duplicate row", async () => {
    const { store, rows } = memoryStore();
    const input = { link: "https://www.ebay.com/itm/117581193435", maxBidCents: 250000 };
    const deps = {
      store,
      fetchItem: async () => item(),
      watchStore: { add: async () => [], list: async () => [] },
    };
    const first = await createListingWatch("148966559056920577", input, deps);
    assert.equal(first.ok, true);
    const second = await createListingWatch("148966559056920577", input, deps);
    assert.equal(second.ok, true);
    if (!second.ok || !("already" in second)) return;
    assert.equal(second.already, true);
    assert.equal(rows().length, 1);
  });
});
