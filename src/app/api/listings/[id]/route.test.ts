import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// DELETE /api/listings/[id] — cancel-to-drafts (Dec 25, 2026 — Dan):
// a live listing moves back to drafts, a draft is discarded for real,
// and nothing else changes. The store is stubbed via require-cache
// injection before the route module is first loaded (same pattern as
// the discord-pull and bot-status route tests) — no database is ever
// touched here; the live transition is covered in
// marketplace-store.test.ts.

type ListingStub = {
  id: string;
  sellerId: string;
  status: string;
  cardId: string;
  card?: { name: string } | null;
  printLabel?: string;
};

const SELLER = "seller-1";
const BUYER = "buyer-1";

let prior: ListingStub | null = null;
let cancelResult: { listing: ListingStub; voidedOffers: { id: string; buyerId: string; amountCents: number; status: string }[] } | null = null;
let updateCalls: { id: string; sellerId: string; patch: Record<string, unknown> }[] = [];
let cancelCalls: { id: string; sellerId: string }[] = [];
let notified: { userId: string; type: string; refId: string }[] = [];
let ordersCancelled: string[] = [];

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

let DELETE: (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

before(async () => {
  inject("@/lib/market-guard", {
    dbErrorResponse: () => Response.json({ error: "db" }, { status: 500 }),
    guardRead: async () => ({ user: { id: SELLER, name: "Seller" } }),
    guardWrite: async () => ({ user: { id: SELLER, name: "Seller" } }),
    noStore: {},
    readBody: async () => ({}),
  });
  inject("@/lib/marketplace", {
    asPhotoUrls: (value: unknown) => value ?? null,
    asPriceCents: (value: unknown) => value ?? null,
  });
  inject("@/lib/marketplace-store", {
    getListing: async () => prior,
    updateListing: async (id: string, sellerId: string, patch: Record<string, unknown>) => {
      updateCalls.push({ id, sellerId, patch });
      return prior ? { ...prior, status: patch.status } : null;
    },
    cancelListingToDraft: async (id: string, sellerId: string) => {
      cancelCalls.push({ id, sellerId });
      return cancelResult;
    },
  });
  inject("@/lib/notifications", {
    emitNotification: async (input: { userId: string; type: string; refId: string }) => {
      notified.push({ userId: input.userId, type: input.type, refId: input.refId });
      return { created: true };
    },
    notifyWatchersForListing: async () => undefined,
  });
  inject("@/lib/order-store", {
    cancelOrdersForListing: async (id: string) => {
      ordersCancelled.push(id);
      return 0;
    },
  });
  inject("@/lib/reddit-import", { parseRedditPostUrl: () => null });
  inject("@/lib/reddit-sync", { syncBackReddit: () => null });
  inject("@/lib/collection-store", { listCollection: async () => [] });
  inject("@/lib/discord", { discordConfigured: () => false });
  inject("@/lib/discord-sale-prompt", { sendSaleRemovalPrompt: async () => undefined });
  inject("@/lib/favorites-store", { getAlertSettings: async () => null });
  inject("@/lib/sale-sync", { buildSaleRemovalPrompt: () => null, findSaleCollectionEntry: () => null });
  inject("@/lib/session", { appOrigin: () => "https://example.test" });
  inject("@/lib/timestamp-photo", { PublishBlockedError: class PublishBlockedError extends Error {} });
  ({ DELETE } = await import("./route"));
});

function request(id: string): Request {
  return new Request(`http://localhost:3000/api/listings/${id}`, { method: "DELETE" });
}

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function reset() {
  updateCalls = [];
  cancelCalls = [];
  notified = [];
  ordersCancelled = [];
  cancelResult = null;
}

const ACTIVE: ListingStub = { id: "listing-1", sellerId: SELLER, status: "active", cardId: "fossil-4", card: { name: "Dragonite" }, printLabel: "Holo" };

describe("DELETE /api/listings/[id] — cancel to drafts", () => {
  it("a draft is discarded via updateListing to cancelled, with no voided offers", async () => {
    reset();
    prior = { ...ACTIVE, status: "draft" };
    const response = await DELETE(request("listing-1"), ctx("listing-1"));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { listing: { status: string }; voidedOffers: unknown[] };
    assert.equal(body.listing.status, "cancelled");
    assert.deepEqual(body.voidedOffers, []);
    assert.equal(updateCalls.length, 1);
    assert.deepEqual(updateCalls[0]?.patch, { status: "cancelled" });
    assert.equal(cancelCalls.length, 0, "discard does not take the cancel-to-draft path");
    assert.equal(notified.length, 0);
  });

  it("a live listing moves to draft and its voided buyers are told", async () => {
    reset();
    prior = { ...ACTIVE };
    cancelResult = {
      listing: { ...ACTIVE, status: "draft" },
      voidedOffers: [{ id: "offer-1", buyerId: BUYER, amountCents: 4200, status: "open" }],
    };
    const response = await DELETE(request("listing-1"), ctx("listing-1"));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { listing: { status: string }; voidedOffers: { id: string }[] };
    assert.equal(body.listing.status, "draft");
    assert.deepEqual(body.voidedOffers.map((offer) => offer.id), ["offer-1"]);
    assert.equal(cancelCalls.length, 1);
    assert.deepEqual(notified, [{ userId: BUYER, type: "offer_declined", refId: "offer-1" }]);
    assert.equal(ordersCancelled.length, 0, "no order to release on an active listing");
  });

  it("cancelling a reserved listing releases its unpaid order", async () => {
    reset();
    prior = { ...ACTIVE, status: "reserved" };
    cancelResult = {
      listing: { ...ACTIVE, status: "draft" },
      voidedOffers: [{ id: "offer-2", buyerId: BUYER, amountCents: 5000, status: "accepted" }],
    };
    const response = await DELETE(request("listing-1"), ctx("listing-1"));
    assert.equal(response.status, 200);
    assert.deepEqual(ordersCancelled, ["listing-1"]);
    assert.deepEqual(notified, [{ userId: BUYER, type: "offer_declined", refId: "offer-2" }]);
  });

  it("a listing that can't be cancelled answers 404", async () => {
    reset();
    prior = { ...ACTIVE, status: "sold" };
    const response = await DELETE(request("listing-1"), ctx("listing-1"));
    assert.equal(response.status, 404);
    assert.equal(cancelCalls.length, 1, "the store was asked and refused");
    assert.equal(notified.length, 0);
  });

  it("someone else's listing answers 404 without touching the store", async () => {
    reset();
    prior = { ...ACTIVE, sellerId: "seller-2" };
    const response = await DELETE(request("listing-1"), ctx("listing-1"));
    assert.equal(response.status, 404);
    assert.equal(cancelCalls.length, 0);
    assert.equal(updateCalls.length, 0);
  });
});
