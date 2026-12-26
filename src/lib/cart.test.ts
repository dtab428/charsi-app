import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addCartItem,
  cartSubtotalCents,
  estimateStripeProcessingCents,
  groupCartBySeller,
  parseCart,
  removeCartItem,
  serializeCart,
  validateCartItems,
  validatedSubtotalCents,
  type CartItem,
  type LiveCartListing,
} from "./cart";

function item(overrides: Partial<CartItem> = {}): CartItem {
  return {
    listingId: "listing-1",
    sellerId: "seller-1",
    title: "Karen's Umbreon — VS #091",
    priceCents: 120000,
    quantity: 1,
    photo: "https://example.com/photo.jpg",
    cardLabel: "Karen's Umbreon · VS #091",
    ...overrides,
  };
}

function live(overrides: Partial<LiveCartListing> = {}): LiveCartListing {
  return { id: "listing-1", sellerId: "seller-1", sellerName: "Dan", status: "active", priceCents: 120000, ...overrides };
}

describe("parseCart", () => {
  it("reads a stored cart and drops malformed lines", () => {
    assert.deepEqual(parseCart(serializeCart([item(), item({ listingId: "listing-2", priceCents: 500 })])), [
      item(),
      item({ listingId: "listing-2", priceCents: 500 }),
    ]);
    assert.deepEqual(parseCart("not json"), []);
    assert.deepEqual(parseCart(""), []);
    assert.deepEqual(parseCart(null), []);
    assert.deepEqual(parseCart(JSON.stringify([{ listingId: "x" }])), []);
    assert.deepEqual(parseCart(JSON.stringify("hello")), []);
  });

  it("collapses a duplicated listing and caps the cart", () => {
    const dupes = [item(), item()];
    assert.equal(parseCart(JSON.stringify(dupes)).length, 1);
    const many = Array.from({ length: 60 }, (_, i) => item({ listingId: `listing-${i}` }));
    assert.equal(parseCart(JSON.stringify(many)).length, 50);
  });
});

describe("addCartItem / removeCartItem / cartSubtotalCents", () => {
  it("adds a new listing once, never a duplicate", () => {
    const first = addCartItem([], item());
    assert.equal(first.added, true);
    assert.equal(first.items.length, 1);
    const second = addCartItem(first.items, item());
    assert.equal(second.added, false);
    assert.equal(second.items.length, 1);
    const other = addCartItem(first.items, item({ listingId: "listing-2" }));
    assert.equal(other.added, true);
    assert.equal(other.items.length, 2);
  });

  it("removes one line and leaves the rest", () => {
    const items = [item(), item({ listingId: "listing-2" })];
    assert.deepEqual(removeCartItem(items, "listing-1"), [item({ listingId: "listing-2" })]);
    assert.deepEqual(removeCartItem(items, "missing"), items);
  });

  it("subtotals price × quantity per line", () => {
    assert.equal(cartSubtotalCents([]), 0);
    assert.equal(cartSubtotalCents([item()]), 120000);
    assert.equal(cartSubtotalCents([item(), item({ listingId: "listing-2", priceCents: 500, quantity: 3 })]), 121500);
  });
});

describe("groupCartBySeller", () => {
  it("groups lines by seller with a per-group subtotal", () => {
    const groups = groupCartBySeller([item(), item({ listingId: "listing-2", sellerId: "seller-2", priceCents: 100 }), item({ listingId: "listing-3", priceCents: 200 })]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].sellerId, "seller-1");
    assert.equal(groups[0].items.length, 2);
    assert.equal(groups[0].subtotalCents, 120200);
    assert.equal(groups[1].sellerId, "seller-2");
    assert.equal(groups[1].subtotalCents, 100);
  });
});

describe("estimateStripeProcessingCents", () => {
  it("is ~2.9% + 30¢ per session, display-only", () => {
    assert.equal(estimateStripeProcessingCents(120000), 3510);
    assert.equal(estimateStripeProcessingCents(100), 33);
    assert.equal(estimateStripeProcessingCents(0), 0);
  });
});

describe("validateCartItems", () => {
  it("a live listing at the same price stays buyable", () => {
    const [checked] = validateCartItems([item()], new Map([["listing-1", live()]]));
    assert.equal(checked.available, true);
    assert.equal(checked.livePriceCents, undefined);
    assert.equal(checked.liveSellerName, "Dan");
  });

  it("a repriced listing stays buyable at the live price", () => {
    const [checked] = validateCartItems([item()], new Map([["listing-1", live({ priceCents: 130000 })]]));
    assert.equal(checked.available, true);
    assert.equal(checked.livePriceCents, 130000);
    assert.equal(validatedSubtotalCents([checked]), 130000);
  });

  it("sold, cancelled, priceless, missing, or changed-hands lines are never buyable", () => {
    const cases: [string, LiveCartListing | undefined, string][] = [
      ["sold", live({ status: "sold" }), "isn’t for sale"],
      ["reserved", live({ status: "reserved" }), "isn’t for sale"],
      ["priceless", live({ priceCents: null }), "no price"],
      ["changed hands", live({ sellerId: "seller-2" }), "changed hands"],
    ];
    for (const [name, liveRow, reasonPart] of cases) {
      const [checked] = validateCartItems([item()], new Map([["listing-1", liveRow!]]));
      assert.equal(checked.available, false, name);
      assert.ok(checked.reason?.includes(reasonPart), `${name}: ${checked.reason}`);
    }
    const [missing] = validateCartItems([item()], new Map());
    assert.equal(missing.available, false);
    assert.ok(missing.reason?.includes("no longer available"));
  });

  it("validatedSubtotalCents counts only buyable lines, at live prices", () => {
    const checked = validateCartItems(
      [item(), item({ listingId: "listing-2", priceCents: 500 })],
      new Map([
        ["listing-1", live({ priceCents: 130000 })],
        ["listing-2", live({ id: "listing-2", status: "sold", priceCents: 500 })],
      ]),
    );
    assert.equal(validatedSubtotalCents(checked), 130000);
  });
});
