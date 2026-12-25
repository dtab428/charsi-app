import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  announceDropLive,
  buildDropLiveEmbed,
  buildDropSoldOutEmbed,
  checkDropClaimForCheckout,
  claimDropUnit,
  claimErrorMessage,
  closeSoldOutDrop,
  dropCheckoutWithoutClaimError,
  dropClaimMessage,
  dropScheduledMessage,
  dropStatus,
  dropUnitsLeft,
  parseDropListingRef,
  parseDropStart,
  payDropClaim,
  releaseDropClaim,
  type ClaimTx,
  type DropClaim,
  type DropInfo,
} from "./drops";

// Live drops (slice 13). The claim transaction is tested against a
// fake in-memory ledger that mimics the real SQL: the row lock, the
// expired-claim release, the live-claim count, and the insert. No
// Discord, Stripe, or Postgres is ever touched.

const NOW = new Date("2026-12-22T20:00:00.000Z");

function info(overrides: Partial<DropInfo> = {}): DropInfo {
  return {
    startsAt: "2026-12-22T19:00:00.000Z",
    channelId: "111111111111111111",
    liveAt: null,
    announcedAt: null,
    soldOutAt: null,
    soldOutAnnouncedAt: null,
    stock: 5,
    activeClaims: 0,
    unitsLeft: 5,
    myClaim: null,
    ...overrides,
  };
}

describe("parseDropStart", () => {
  it("parses in-Nm / in-Nh / in-Nd relative times", () => {
    assert.equal(parseDropStart("in 30m", NOW)?.toISOString(), "2026-12-22T20:30:00.000Z");
    assert.equal(parseDropStart("in 2h", NOW)?.toISOString(), "2026-12-22T22:00:00.000Z");
    assert.equal(parseDropStart("in 3d", NOW)?.toISOString(), "2026-12-25T20:00:00.000Z");
    assert.equal(parseDropStart("in 90m", NOW)?.toISOString(), "2026-12-22T21:30:00.000Z");
  });

  it("parses an ISO datetime", () => {
    assert.equal(parseDropStart("2026-12-23T18:00:00Z", NOW)?.toISOString(), "2026-12-23T18:00:00.000Z");
  });

  it("rejects the past, garbage, and more than 30 days out", () => {
    assert.equal(parseDropStart("2026-12-22T19:00:00Z", NOW), null);
    assert.equal(parseDropStart("tomorrow", NOW), null);
    assert.equal(parseDropStart("in 0h", NOW), null);
    assert.equal(parseDropStart("in 31d", NOW), null);
    assert.equal(parseDropStart("in 721h", NOW), null);
    assert.equal(parseDropStart("", NOW), null);
  });
});

describe("claimErrorMessage", () => {
  it("has one plain line per failure", () => {
    assert.match(claimErrorMessage("not-a-drop"), /isn't a drop/);
    assert.match(claimErrorMessage("not-live"), /hasn't gone live yet/);
    assert.match(claimErrorMessage("sold-out"), /sold out/);
    assert.match(claimErrorMessage("already-claimed"), /already claimed/);
    assert.match(claimErrorMessage("own-listing"), /your own drop/);
    assert.match(claimErrorMessage("not-setup"), /migration 021/);
  });
});

describe("dropStatus", () => {
  it("is scheduled before the start time and live at/after it", () => {
    assert.equal(dropStatus(info(), "active", NOW), "live");
    assert.equal(dropStatus(info({ startsAt: "2026-12-22T21:00:00.000Z" }), "active", NOW), "scheduled");
    assert.equal(dropStatus(info({ liveAt: "2026-12-22T19:00:00.000Z" }), "active", NOW), "live");
  });

  it("is scheduled while the listing is still a draft, even past the start time", () => {
    assert.equal(dropStatus(info(), "draft", NOW), "scheduled");
  });

  it("is sold out when the listing sold, the drop closed, or no units are left", () => {
    assert.equal(dropStatus(info(), "sold", NOW), "sold-out");
    assert.equal(dropStatus(info({ soldOutAt: "2026-12-22T19:30:00.000Z" }), "active", NOW), "sold-out");
    assert.equal(dropStatus(info({ unitsLeft: 0, activeClaims: 5, stock: 5 }), "active", NOW), "sold-out");
  });
});

describe("dropUnitsLeft", () => {
  it("is stock minus held units, never below zero", () => {
    assert.equal(dropUnitsLeft(5, 2), 3);
    assert.equal(dropUnitsLeft(1, 1), 0);
    assert.equal(dropUnitsLeft(1, 4), 0);
  });
});

describe("parseDropListingRef", () => {
  it("accepts a bare listing id or a Charsi listing URL", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    assert.equal(parseDropListingRef(id), id);
    assert.equal(parseDropListingRef(`https://charsi-app.vercel.app/listings/${id}`), id);
    assert.equal(parseDropListingRef("/listings/123e4567-e89b-12d3-a456-426614174000?claim=1"), id);
  });

  it("rejects anything else", () => {
    assert.equal(parseDropListingRef("karen's umbreon"), null);
    assert.equal(parseDropListingRef(""), null);
  });
});

describe("buildDropLiveEmbed / buildDropSoldOutEmbed", () => {
  it("the live embed names the card, price, units left, and how to claim", () => {
    const embed = buildDropLiveEmbed({
      cardName: "Karen's Umbreon",
      printLabel: "Holo",
      condition: "PSA 8",
      priceCents: 5000,
      sellerName: "dtab428",
      listingUrl: "https://charsi-app.vercel.app/listings/abc",
      unitsLeft: 3,
    });
    assert.match(embed.title ?? "", /LIVE DROP/);
    assert.match(embed.description ?? "", /Karen's Umbreon/);
    assert.match(embed.description ?? "", /\$50\.00/);
    assert.match(embed.description ?? "", /3 left/);
    assert.match((embed.fields ?? []).map((field) => field.value).join(" "), /\/claim/);
  });

  it("the sold-out embed says every unit is claimed", () => {
    const embed = buildDropSoldOutEmbed({
      cardName: "Karen's Umbreon",
      printLabel: "Holo",
      condition: "PSA 8",
      priceCents: 5000,
      sellerName: "dtab428",
      listingUrl: "https://charsi-app.vercel.app/listings/abc",
      unitsLeft: 0,
    });
    assert.match(embed.title ?? "", /Sold out/);
    assert.match(embed.description ?? "", /every unit claimed/);
  });
});

describe("dropScheduledMessage / dropClaimMessage", () => {
  it("the scheduled message names the go-live time and the publish step", () => {
    const message = dropScheduledMessage({
      cardName: "Karen's Umbreon",
      priceCents: 5000,
      stock: 3,
      startsAt: new Date("2026-12-23T18:00:00.000Z"),
      listingUrl: "https://charsi-app.vercel.app/listings/abc",
      channelName: "sell-graded",
    });
    assert.match(message, /Karen's Umbreon × 3 at \$50\.00/);
    assert.match(message, /publish it before then/);
    assert.match(message, /#sell-graded/);
  });

  it("the claim message names the one-hour hold and the pay link", () => {
    const message = dropClaimMessage({ cardName: "Karen's Umbreon", priceCents: 5000, listingUrl: "https://charsi-app.vercel.app/listings/abc", unitsLeft: 2 });
    assert.match(message, /held for you for an hour/);
    assert.match(message, /https:\/\/charsi-app\.vercel\.app\/listings\/abc/);
    assert.match(message, /2 left after yours/);
  });
});

/**
 * Fake ledger for claimDropUnit: mimics the real SQL closely enough
 * to prove the mechanism — the FOR UPDATE row lock is asserted on the
 * SQL itself, and the fake serializes transactions through a mutex
 * the way the lock serializes them in Postgres.
 */
type FakeClaim = { id: string; buyerId: string; status: string; expiresAt: Date };

function makeFakeLedger(opts: { stock?: number; status?: string; startsAt?: Date; liveAt?: Date | null; sellerId?: string; now?: Date } = {}) {
  const stock = opts.stock ?? 3;
  const status = opts.status ?? "active";
  const startsAt = opts.startsAt ?? new Date("2026-12-22T19:00:00.000Z");
  let liveAt = opts.liveAt ?? null;
  const sellerId = opts.sellerId ?? "seller-1";
  const now = opts.now ?? NOW;
  const claims: FakeClaim[] = [];
  const seenSql: string[] = [];
  let seq = 0;
  // Serializes transactions the way the FOR UPDATE lock does in Postgres.
  let chain = Promise.resolve();
  const query = (async (text: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => {
    seenSql.push(text);
    if (text.includes("FOR UPDATE")) {
      return [{ id: "listing-1", seller_id: sellerId, status, quantity: stock, drop_starts_at: startsAt, drop_live_at: liveAt }];
    }
    if (text.includes("SET drop_live_at")) {
      liveAt = new Date(now.getTime());
      return [];
    }
    if (text.includes("SET status = 'expired'")) {
      for (const claim of claims) if (claim.status === "claimed" && claim.expiresAt.getTime() <= now.getTime()) claim.status = "expired";
      return [];
    }
    if (text.includes("COUNT(*)")) {
      const active = claims.filter((claim) => claim.status === "claimed" && claim.expiresAt.getTime() > now.getTime()).length;
      return [{ count: String(active) }];
    }
    if (text.includes("FROM drop_claims WHERE listing_id = $1 AND buyer_id")) {
      const mine = claims.filter((claim) => claim.buyerId === params[1] && claim.status === "claimed" && claim.expiresAt.getTime() > now.getTime());
      return mine.map((claim) => ({ id: claim.id }));
    }
    if (text.startsWith("INSERT INTO drop_claims")) {
      seq += 1;
      const claim: FakeClaim = { id: `claim-${seq}`, buyerId: params[1] as string, status: "claimed", expiresAt: new Date(now.getTime() + 3_600_000) };
      claims.push(claim);
      return [{ id: claim.id, created_at: now, expires_at: claim.expiresAt }];
    }
    return [];
  }) as unknown as ClaimTx;
  const runTx = <T>(work: (q: ClaimTx) => Promise<T>): Promise<T> => {
    const run = chain.then(() => work(query));
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  return { runTx, claims, seenSql, expireAll: () => claims.forEach((claim) => (claim.expiresAt = new Date(now.getTime() - 1000))) };
}

describe("claimDropUnit", () => {
  it("claims one unit and reports the units left", async () => {
    const fake = makeFakeLedger({ stock: 3 });
    const result = await claimDropUnit("listing-1", "buyer-1", { runTx: fake.runTx, now: NOW });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.unitsLeft, 2);
      assert.equal(result.claim.buyerId, "buyer-1");
      assert.equal(result.claim.status, "claimed");
    }
    assert.match(fake.seenSql.join("\n"), /FOR UPDATE/);
  });

  it("does not oversell: concurrent claims for the last units serialize and only stock-many succeed", async () => {
    const fake = makeFakeLedger({ stock: 3 });
    const results = await Promise.all(
      ["buyer-1", "buyer-2", "buyer-3", "buyer-4", "buyer-5"].map((buyer) => claimDropUnit("listing-1", buyer, { runTx: fake.runTx, now: NOW })),
    );
    const succeeded = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);
    assert.equal(succeeded.length, 3);
    assert.equal(failed.length, 2);
    assert.ok(failed.every((result) => !result.ok && result.reason === "sold-out"));
    assert.equal(fake.claims.filter((claim) => claim.status === "claimed").length, 3);
  });

  it("a second claim by the same buyer is refused while the first is live", async () => {
    const fake = makeFakeLedger({ stock: 3 });
    const first = await claimDropUnit("listing-1", "buyer-1", { runTx: fake.runTx, now: NOW });
    assert.equal(first.ok, true);
    const second = await claimDropUnit("listing-1", "buyer-1", { runTx: fake.runTx, now: NOW });
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.reason, "already-claimed");
  });

  it("an expired claim releases its unit for the next buyer", async () => {
    const fake = makeFakeLedger({ stock: 1 });
    const first = await claimDropUnit("listing-1", "buyer-1", { runTx: fake.runTx, now: NOW });
    assert.equal(first.ok, true);
    fake.expireAll();
    const second = await claimDropUnit("listing-1", "buyer-2", { runTx: fake.runTx, now: NOW });
    assert.equal(second.ok, true);
    assert.equal(fake.claims.find((claim) => claim.buyerId === "buyer-1")?.status, "expired");
  });

  it("refuses a claim before the drop goes live, on the seller's own listing, and on a non-drop", async () => {
    const early = makeFakeLedger({ startsAt: new Date("2026-12-22T21:00:00.000Z") });
    const notLive = await claimDropUnit("listing-1", "buyer-1", { runTx: early.runTx, now: NOW });
    assert.equal(notLive.ok, false);
    if (!notLive.ok) assert.equal(notLive.reason, "not-live");

    const own = makeFakeLedger({ sellerId: "buyer-1" });
    const ownResult = await claimDropUnit("listing-1", "buyer-1", { runTx: own.runTx, now: NOW });
    assert.equal(ownResult.ok, false);
    if (!ownResult.ok) assert.equal(ownResult.reason, "own-listing");

    const sold = makeFakeLedger({ status: "sold" });
    const soldResult = await claimDropUnit("listing-1", "buyer-1", { runTx: sold.runTx, now: NOW });
    assert.equal(soldResult.ok, false);
    if (!soldResult.ok) assert.equal(soldResult.reason, "sold-out");
  });

  it("lazily goes live inside the claim when the start time has passed", async () => {
    const fake = makeFakeLedger({ liveAt: null });
    const result = await claimDropUnit("listing-1", "buyer-1", { runTx: fake.runTx, now: NOW });
    assert.equal(result.ok, true);
    assert.ok(fake.seenSql.some((sql) => sql.includes("SET drop_live_at")));
  });
});

function fakeListing() {
  return {
    id: "123e4567-e89b-12d3-a456-426614174000",
    sellerId: "seller-1",
    sellerName: "dtab428",
    sellerAvatar: null,
    cardId: "karens-umbreon",
    printSlug: "holo",
    // Merge resolution (PR #33 onto slice 13): ListingRow gained these
    // required fields in slice 14 (migration 022); drops are cards.
    productType: "card" as const,
    title: null,
    kind: "graded" as const,
    company: "PSA",
    grade: "8",
    wear: null,
    quantity: 3,
    priceCents: 5000,
    currency: "USD",
    notes: "",
    status: "active" as const,
    listingType: "fixed" as const,
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    currentBidderName: null,
    photos: [],
    certNumber: null,
    source: "discord",
    originRef: null,
    card: { id: "karens-umbreon", name: "Karen's Umbreon" } as never,
    printLabel: "Holo",
    catalogImage: "",
    lotItems: null,
    createdAt: "2026-12-22T19:00:00.000Z",
    updatedAt: "2026-12-22T19:00:00.000Z",
  };
}

describe("announceDropLive", () => {
  it("posts once: a second call finds the slot taken and sends nothing", async () => {
    let slotTaken = false;
    let sends = 0;
    const deps = {
      getListingFn: async () => fakeListing(),
      getDropInfoFn: async () => info(),
      claimSlot: async () => {
        if (slotTaken) return false;
        slotTaken = true;
        return true;
      },
      releaseSlot: async () => {
        slotTaken = false;
      },
      send: async () => {
        sends += 1;
        return { configured: true, ok: true };
      },
    };
    assert.equal(await announceDropLive("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), true);
    assert.equal(await announceDropLive("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), false);
    assert.equal(sends, 1);
  });

  it("a failed send releases the slot so the next run retries", async () => {
    let slotTaken = false;
    let releases = 0;
    const deps = {
      getListingFn: async () => fakeListing(),
      getDropInfoFn: async () => info(),
      claimSlot: async () => {
        if (slotTaken) return false;
        slotTaken = true;
        return true;
      },
      releaseSlot: async () => {
        slotTaken = false;
        releases += 1;
      },
      send: async () => ({ configured: true, ok: false }),
    };
    assert.equal(await announceDropLive("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), false);
    assert.equal(releases, 1);
    assert.equal(slotTaken, false);
  });

  it("sends nothing when the drop has no announcement channel", async () => {
    let sends = 0;
    const deps = {
      getListingFn: async () => fakeListing(),
      getDropInfoFn: async () => info({ channelId: null }),
      claimSlot: async () => true,
      releaseSlot: async () => undefined,
      send: async () => {
        sends += 1;
        return { configured: true, ok: true };
      },
    };
    assert.equal(await announceDropLive("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), false);
    assert.equal(sends, 0);
  });
});

describe("closeSoldOutDrop", () => {
  it("flips a zero-stock drop to sold and announces it once", async () => {
    let sends = 0;
    let flipped = false;
    const deps = {
      getListingFn: async () => ({ ...fakeListing(), status: "sold" as const, quantity: 0 }),
      getDropInfoFn: async () => info({ soldOutAt: "2026-12-22T20:00:00.000Z", unitsLeft: 0, stock: 0 }),
      claimSlot: async () => true,
      releaseSlot: async () => undefined,
      query: async () => {
        if (flipped) return [];
        flipped = true;
        return [{ id: "123e4567-e89b-12d3-a456-426614174000" }];
      },
      send: async () => {
        sends += 1;
        return { configured: true, ok: true };
      },
    };
    assert.equal(await closeSoldOutDrop("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), true);
    assert.equal(sends, 1);
    // Second call: the flip no longer matches, so nothing posts again.
    assert.equal(await closeSoldOutDrop("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), false);
    assert.equal(sends, 1);
  });

  it("does nothing when stock remains", async () => {
    let sends = 0;
    const deps = {
      getListingFn: async () => fakeListing(),
      getDropInfoFn: async () => info(),
      claimSlot: async () => true,
      releaseSlot: async () => undefined,
      query: async () => [],
      send: async () => {
        sends += 1;
        return { configured: true, ok: true };
      },
    };
    assert.equal(await closeSoldOutDrop("123e4567-e89b-12d3-a456-426614174000", "https://charsi-app.vercel.app", deps), false);
    assert.equal(sends, 0);
  });
});

/**
 * The drop half of POST /api/checkout (slice 13), tested through the
 * pure check the route calls — the same error strings, the same
 * order, the same one-unit amount and session-expiry alignment the
 * route answers with. The listing in the fixture has quantity 3:
 * the amount is still one unit's price, never price × quantity.
 */
function liveClaim(overrides: Partial<DropClaim> = {}): DropClaim {
  return {
    id: "claim-1",
    listingId: "listing-1",
    buyerId: "buyer-1",
    status: "claimed",
    createdAt: "2026-12-22T19:00:00.000Z",
    expiresAt: "2026-12-22T21:00:00.000Z",
    paidAt: null,
    ...overrides,
  };
}

describe("checkDropClaimForCheckout", () => {
  const base = { listingId: "listing-1", buyerId: "buyer-1", priceCents: 5000, dropInfo: info(), listingStatus: "active", now: NOW };

  it("a live claim pays one unit at the listing price, and the session expires when the claim does", () => {
    const result = checkDropClaimForCheckout({ ...base, claim: liveClaim() });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.amountCents, 5000);
      assert.equal(result.sessionExpiresAt, Math.floor(Date.parse("2026-12-22T21:00:00.000Z") / 1000));
      // Session-expiry alignment: the session outlives Stripe's
      // 30-minute minimum by the same margin the claim has left.
      assert.ok(result.sessionExpiresAt - Math.floor(NOW.getTime() / 1000) >= 31 * 60);
    }
  });

  it("a missing claim, or one for another listing, is not for this listing", () => {
    for (const claim of [null, liveClaim({ listingId: "listing-2" })]) {
      const result = checkDropClaimForCheckout({ ...base, claim });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /isn't for this listing/);
    }
  });

  it("another buyer's claim belongs to someone else", () => {
    const result = checkDropClaimForCheckout({ ...base, claim: liveClaim({ buyerId: "buyer-2" }) });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /belongs to someone else/);
  });

  it("an expired claim — by time, or by status — has expired", () => {
    for (const claim of [
      liveClaim({ expiresAt: "2026-12-22T19:59:00.000Z" }),
      liveClaim({ expiresAt: "2026-12-22T20:00:00.000Z" }),
      liveClaim({ status: "paid", paidAt: "2026-12-22T19:30:00.000Z" }),
      liveClaim({ status: "released" }),
    ]) {
      const result = checkDropClaimForCheckout({ ...base, claim });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /has expired/);
    }
  });

  it("under 31 minutes left cannot start a session; exactly 31 minutes can", () => {
    const short = checkDropClaimForCheckout({ ...base, claim: liveClaim({ expiresAt: new Date(NOW.getTime() + 30 * 60_000).toISOString() }) });
    assert.equal(short.ok, false);
    if (!short.ok) assert.match(short.error, /about to expire/);
    const edge = checkDropClaimForCheckout({ ...base, claim: liveClaim({ expiresAt: new Date(NOW.getTime() + 31 * 60_000).toISOString() }) });
    assert.equal(edge.ok, true);
    const comfortable = checkDropClaimForCheckout({ ...base, claim: liveClaim({ expiresAt: new Date(NOW.getTime() + 31 * 60_000 + 1000).toISOString() }) });
    assert.equal(comfortable.ok, true);
  });

  it("a drop that is not live — scheduled, sold out, draft, or no drop row — is not live right now", () => {
    for (const [dropInfo, listingStatus] of [
      [info({ startsAt: "2026-12-22T21:00:00.000Z" }), "active"],
      [info({ unitsLeft: 0, activeClaims: 5, stock: 5 }), "active"],
      [info(), "draft"],
      [null, "active"],
    ] as [DropInfo | null, string][]) {
      const result = checkDropClaimForCheckout({ ...base, claim: liveClaim(), dropInfo, listingStatus });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /isn't live right now/);
    }
  });
});

describe("dropCheckoutWithoutClaimError", () => {
  it("a drop listing without a claim must claim one unit first", () => {
    assert.match(dropCheckoutWithoutClaimError(info()) ?? "", /claim one unit first/);
  });

  it("a non-drop listing has no such error", () => {
    assert.equal(dropCheckoutWithoutClaimError(null), null);
  });
});

/**
 * Fake ledger for payDropClaim / releaseDropClaim: mimics the real
 * SQL — the conditional paid flip (only from a live claim) and the
 * quantity decrement — so the webhook-side paid transition is proven
 * without Stripe or Postgres.
 */
function makeFakePayLedger(opts: { stock?: number; claim?: DropClaim; now?: Date } = {}) {
  const now = opts.now ?? NOW;
  const claim = opts.claim ?? liveClaim();
  let status = claim.status;
  const expiresAt = new Date(claim.expiresAt);
  let quantity = opts.stock ?? 3;
  const seenSql: string[] = [];
  const closeCalls: { listingId: string; origin: string }[] = [];
  let closeResult = false;
  let chain = Promise.resolve();
  const query = (async (text: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => {
    seenSql.push(text);
    if (text.includes("SET status = 'paid'")) {
      if (status === "claimed" && expiresAt.getTime() > now.getTime()) {
        status = "paid";
        return [{ listing_id: "listing-1" }];
      }
      return [];
    }
    if (text.includes("SET quantity = GREATEST")) {
      quantity = Math.max(0, quantity - 1);
      return [];
    }
    if (text.includes("SET status = 'released'")) {
      if (status === "claimed") {
        status = "released";
        return [{ id: params[0] }];
      }
      return [];
    }
    return [];
  }) as unknown as ClaimTx;
  const runTx = <T>(work: (q: ClaimTx) => Promise<T>): Promise<T> => {
    const run = chain.then(() => work(query));
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const closeSoldOut = async (listingId: string, origin: string): Promise<boolean> => {
    closeCalls.push({ listingId, origin });
    return closeResult;
  };
  return {
    runTx,
    query: query as (text: string, params?: unknown[]) => Promise<{ id: string }[]>,
    closeSoldOut,
    seenSql,
    closeCalls,
    setCloseResult: (value: boolean) => {
      closeResult = value;
    },
    get quantity() {
      return quantity;
    },
    get status() {
      return status;
    },
  };
}

describe("payDropClaim", () => {
  it("pays a live claim, decrements quantity by one, and asks the sold-out closer", async () => {
    const fake = makeFakePayLedger({ stock: 3 });
    const result = await payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut });
    assert.deepEqual(result, { paid: true, soldOut: false });
    assert.equal(fake.quantity, 2);
    assert.equal(fake.status, "paid");
    assert.equal(fake.closeCalls.length, 1);
    assert.equal(fake.closeCalls[0]?.listingId, "listing-1");
    assert.match(fake.seenSql.join("\n"), /status = 'claimed' AND expires_at > now\(\)/);
    assert.match(fake.seenSql.join("\n"), /quantity = GREATEST\(quantity - 1, 0\)/);
  });

  it("is idempotent: a redelivered webhook pays nothing twice", async () => {
    const fake = makeFakePayLedger({ stock: 3 });
    const first = await payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut });
    assert.deepEqual(first, { paid: true, soldOut: false });
    const second = await payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut });
    assert.deepEqual(second, { paid: false, soldOut: false });
    assert.equal(fake.quantity, 2);
    assert.equal(fake.closeCalls.length, 1);
  });

  it("concurrent redeliveries pay once: the first wins, the second finds no live claim", async () => {
    const fake = makeFakePayLedger({ stock: 3 });
    const results = await Promise.all([
      payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut }),
      payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut }),
    ]);
    assert.equal(results.filter((result) => result.paid).length, 1);
    assert.equal(fake.quantity, 2);
  });

  it("the last unit closes the drop when the closer says sold out", async () => {
    const fake = makeFakePayLedger({ stock: 1 });
    fake.setCloseResult(true);
    const result = await payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut });
    assert.deepEqual(result, { paid: true, soldOut: true });
    assert.equal(fake.quantity, 0);
  });

  it("a paid claim that does not close the drop is still paid", async () => {
    const fake = makeFakePayLedger({ stock: 1 });
    fake.setCloseResult(false);
    const result = await payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut });
    assert.deepEqual(result, { paid: true, soldOut: false });
    assert.equal(fake.quantity, 0);
  });

  it("an expired claim pays nothing and decrements nothing", async () => {
    const fake = makeFakePayLedger({ stock: 3, claim: liveClaim({ expiresAt: "2026-12-22T19:00:00.000Z" }) });
    const result = await payDropClaim("claim-1", "https://charsi-app.vercel.app", { runTx: fake.runTx, closeSoldOut: fake.closeSoldOut });
    assert.deepEqual(result, { paid: false, soldOut: false });
    assert.equal(fake.quantity, 3);
    assert.equal(fake.closeCalls.length, 0);
  });
});

describe("releaseDropClaim", () => {
  it("releases a live claim once, then reports nothing left to release", async () => {
    const fake = makeFakePayLedger({ stock: 3 });
    assert.equal(await releaseDropClaim("claim-1", { query: fake.query }), true);
    assert.equal(fake.status, "released");
    assert.equal(await releaseDropClaim("claim-1", { query: fake.query }), false);
  });

  it("a paid claim is not released", async () => {
    const fake = makeFakePayLedger({ stock: 3, claim: liveClaim({ status: "paid", paidAt: "2026-12-22T19:30:00.000Z" }) });
    assert.equal(await releaseDropClaim("claim-1", { query: fake.query }), false);
  });
});
