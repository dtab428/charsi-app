import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canTransitionOrder, getSampleOrderIds, markSampleOrders } from "./order-store";
import type { Order } from "./orders";

describe("canTransitionOrder", () => {
  it("allows the happy path unpaid → paid → shipped → delivered", () => {
    assert.equal(canTransitionOrder("unpaid", "paid"), true);
    assert.equal(canTransitionOrder("paid", "shipped"), true);
    assert.equal(canTransitionOrder("shipped", "delivered"), true);
  });

  it("allows cancelling an unpaid order and refunding a paid or shipped one", () => {
    assert.equal(canTransitionOrder("unpaid", "cancelled"), true);
    assert.equal(canTransitionOrder("paid", "refunded"), true);
    assert.equal(canTransitionOrder("shipped", "refunded"), true);
    assert.equal(canTransitionOrder("delivered", "refunded"), true);
  });

  it("allows disputing any live order and restores it or refunds it after", () => {
    assert.equal(canTransitionOrder("paid", "disputed"), true);
    assert.equal(canTransitionOrder("delivered", "disputed"), true);
    assert.equal(canTransitionOrder("disputed", "paid"), true);
    assert.equal(canTransitionOrder("disputed", "shipped"), true);
    assert.equal(canTransitionOrder("disputed", "delivered"), true);
    assert.equal(canTransitionOrder("disputed", "refunded"), true);
  });

  it("forbids skipping steps and any move out of a terminal state", () => {
    assert.equal(canTransitionOrder("unpaid", "shipped"), false);
    assert.equal(canTransitionOrder("unpaid", "delivered"), false);
    assert.equal(canTransitionOrder("paid", "delivered"), false);
    assert.equal(canTransitionOrder("paid", "cancelled"), false);
    assert.equal(canTransitionOrder("refunded", "paid"), false);
    assert.equal(canTransitionOrder("cancelled", "paid"), false);
    assert.equal(canTransitionOrder("disputed", "cancelled"), false);
    assert.equal(canTransitionOrder("delivered", "shipped"), false);
  });
});

function sampleOrder(id: string): Order {
  return {
    id,
    date: "2026-12-20",
    cardName: "Umbreon",
    printLabel: "Holo",
    condition: "PSA 9",
    priceCents: 6666600,
    status: "delivered",
    role: "sold",
    buyer: "Sample buyer",
    seller: "you",
    breakdown: { itemCents: 6666600, shippingCents: null, feesCents: null, taxCents: null, totalCents: 6666600 },
    shipping: { carrier: null, trackingNumber: null, address: null },
    paymentMethod: null,
    isDemo: false,
  };
}

describe("markSampleOrders", () => {
  it("flags only the ids in the sample set", () => {
    const orders = [sampleOrder("a"), sampleOrder("b")];
    const marked = markSampleOrders(orders, new Set(["b"]));
    assert.equal(marked[0]?.isDemo, false);
    assert.equal(marked[1]?.isDemo, true);
    // The input rows are not mutated.
    assert.equal(orders[1]?.isDemo, false);
  });

  it("returns the same list when nothing is flagged", () => {
    const orders = [sampleOrder("a")];
    assert.equal(markSampleOrders(orders, new Set()), orders);
  });
});

describe("getSampleOrderIds", () => {
  it("returns an empty set when the database is not set up", async () => {
    assert.deepEqual(await getSampleOrderIds(["some-id"]), new Set());
  });

  it("returns an empty set for no ids without touching the database", async () => {
    assert.deepEqual(await getSampleOrderIds([]), new Set());
  });
});
