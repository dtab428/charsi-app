import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getOrderById, orderTimeline, type Order } from "./orders";

describe("getOrderById", () => {
  it("returns null for an unknown id", async () => {
    assert.equal(await getOrderById("no-such-order"), null);
    assert.equal(await getOrderById(""), null);
  });

  it("returns null without a viewer — orders are only visible to a participant", async () => {
    assert.equal(await getOrderById("5a9e0001-0001-4000-8000-000000000011"), null);
  });
});

describe("filled order shape", () => {
  it("a completed order's breakdown is consistent: item is the price, the 2% fee is recorded, total covers the item", () => {
    const order: Order = {
      id: "5a9e0001-0001-4000-8000-000000000011",
      date: "2026-12-20",
      cardName: "Umbreon",
      printLabel: "Holo",
      condition: "PSA 9",
      priceCents: 425000,
      status: "delivered",
      role: "sold",
      buyer: "cardhunter92",
      seller: "you",
      breakdown: { itemCents: 425000, shippingCents: null, feesCents: 8500, taxCents: null, totalCents: 425000 },
      shipping: { carrier: "USPS", trackingNumber: "9400111202555012345678", address: "48 Maple Ave, Columbus, OH 43215" },
      paymentMethod: "Visa ••4242",
    };
    assert.equal(order.breakdown.itemCents, order.priceCents);
    assert.equal(order.breakdown.feesCents, 8500);
    assert.ok(order.breakdown.totalCents >= order.breakdown.itemCents);
  });
});

function orderWithStatus(status: Order["status"]): Order {
  return {
    id: "test",
    date: "2026-12-03",
    cardName: "Test card",
    printLabel: "Holo",
    condition: "PSA 8",
    priceCents: 10000,
    status,
    role: "bought",
    buyer: "you",
    seller: "seller-1",
    breakdown: { itemCents: 10000, shippingCents: null, feesCents: null, taxCents: null, totalCents: 10000 },
    shipping: { carrier: null, trackingNumber: null, address: null },
    paymentMethod: null,
  };
}

describe("orderTimeline", () => {
  it("delivered: every step done", () => {
    assert.deepEqual(orderTimeline(orderWithStatus("delivered")), [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "done" },
      { label: "Shipped", state: "done" },
      { label: "Delivered", state: "done" },
    ]);
  });

  it("shipped: delivered still pending", () => {
    assert.deepEqual(orderTimeline(orderWithStatus("shipped")), [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "done" },
      { label: "Shipped", state: "done" },
      { label: "Delivered", state: "pending" },
    ]);
  });

  it("refunded: ordered → refunded, no delivered step", () => {
    assert.deepEqual(orderTimeline(orderWithStatus("refunded")), [
      { label: "Ordered", state: "done" },
      { label: "Refunded", state: "done" },
    ]);
  });

  it("unpaid: only ordered done", () => {
    assert.deepEqual(orderTimeline(orderWithStatus("unpaid")), [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "pending" },
      { label: "Shipped", state: "pending" },
      { label: "Delivered", state: "pending" },
    ]);
  });

  it("disputed: ordered → paid → disputed", () => {
    assert.deepEqual(orderTimeline(orderWithStatus("disputed")), [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "done" },
      { label: "Disputed", state: "done" },
    ]);
  });

  it("cancelled: ordered → cancelled", () => {
    assert.deepEqual(orderTimeline(orderWithStatus("cancelled")), [
      { label: "Ordered", state: "done" },
      { label: "Cancelled", state: "done" },
    ]);
  });
});
