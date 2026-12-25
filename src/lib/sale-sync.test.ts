import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSaleRemovalPrompt, decrementCollectionForSale, findSaleCollectionEntry, recordCharsiSale } from "./sale-sync";
import type { CollectionEntry } from "./collection-store";
import type { PublicListing } from "./marketplace";

// Sale → collection sync (slice 8): a Charsi-checkout sale decrements
// automatically; an off-platform sale only moves on a yes. The store is
// faked in memory — no test ever touches the real collection store.

function listing(overrides: Partial<PublicListing> = {}): PublicListing {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    sellerId: "111111111111111111",
    sellerName: "Dan",
    sellerAvatar: null,
    cardId: "karens-umbreon",
    printSlug: "holo",
    kind: "graded",
    company: "PSA",
    grade: "8",
    wear: null,
    quantity: 1,
    priceCents: 200_000,
    currency: "USD",
    notes: "",
    status: "sold",
    listingType: "fixed",
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    currentBidderName: null,
    photos: [],
    certNumber: "12345678",
    source: "charsi",
    originRef: null,
    productType: "card",
    title: null,
    card: null,
    printLabel: "Holo",
    catalogImage: "",
    lotItems: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  };
}

function entry(overrides: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    id: "entry-1",
    cardId: "karens-umbreon",
    kind: "graded",
    company: "PSA",
    grade: "8",
    printing: "holo",
    wear: null,
    quantity: 2,
    addedAt: 1_700_000_000,
    certNumber: "12345678",
    slabPhotos: [],
    ...overrides,
  };
}

function fakeStore(initial: CollectionEntry[]) {
  let entries = [...initial];
  return {
    entries: () => entries,
    list: async () => entries,
    setQty: async (_userId: string, id: string, quantity: number) => {
      entries = entries.map((current) => (current.id === id ? { ...current, quantity } : current));
      return entries;
    },
    remove: async (_userId: string, id: string) => {
      entries = entries.filter((current) => current.id !== id);
      return entries;
    },
  };
}

describe("findSaleCollectionEntry", () => {
  it("matches by card + kind + grader + grade", () => {
    assert.equal(findSaleCollectionEntry([entry()], listing())?.id, "entry-1");
  });

  it("returns null when the seller has no matching copy — never a silent delete", () => {
    assert.equal(findSaleCollectionEntry([], listing()), null);
    assert.equal(findSaleCollectionEntry([entry({ grade: "9" })], listing()), null);
    assert.equal(findSaleCollectionEntry([entry({ kind: "raw", company: null, grade: null })], listing()), null);
  });

  it("a cert match wins over a grade match", () => {
    const plain = entry({ id: "plain", certNumber: null });
    const certed = entry({ id: "certed", certNumber: "12345678" });
    assert.equal(findSaleCollectionEntry([plain, certed], listing())?.id, "certed");
  });
});

describe("decrementCollectionForSale", () => {
  it("decrements by the sold quantity and keeps the entry above zero", async () => {
    const store = fakeStore([entry({ quantity: 3 })]);
    const result = await decrementCollectionForSale("111111111111111111", listing({ quantity: 1 }), store);
    assert.deepEqual(result, { entryId: "entry-1", remaining: 2, removed: false });
    assert.equal(store.entries()[0]?.quantity, 2);
  });

  it("removes the entry at zero", async () => {
    const store = fakeStore([entry({ quantity: 1 })]);
    const result = await decrementCollectionForSale("111111111111111111", listing({ quantity: 1 }), store);
    assert.deepEqual(result, { entryId: "entry-1", remaining: 0, removed: true });
    assert.equal(store.entries().length, 0);
  });

  it("removes the entry when the sold quantity covers it", async () => {
    const store = fakeStore([entry({ quantity: 2 })]);
    const result = await decrementCollectionForSale("111111111111111111", listing({ quantity: 2 }), store);
    assert.equal(result?.removed, true);
  });

  it("returns null with no matching entry — nothing is deleted on a guess", async () => {
    const store = fakeStore([]);
    assert.equal(await decrementCollectionForSale("111111111111111111", listing(), store), null);
    assert.equal(store.entries().length, 0);
  });

  it("recordCharsiSale is the same automatic path the webhook calls", async () => {
    const store = fakeStore([entry({ quantity: 1 })]);
    const result = await recordCharsiSale("111111111111111111", listing({ quantity: 1 }), store);
    assert.deepEqual(result, { entryId: "entry-1", remaining: 0, removed: true });
    assert.equal(store.entries().length, 0);
  });
});

describe("buildSaleRemovalPrompt", () => {
  it("names the sold card and the entry the yes would move", () => {
    const prompt = buildSaleRemovalPrompt({ ...listing(), cardName: "Karen's Umbreon" }, entry());
    assert.equal(prompt.entryId, "entry-1");
    assert.equal(prompt.quantityAtPrompt, 2);
    assert.match(prompt.description, /Karen's Umbreon/);
  });
});
