import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getOrderById, orderTimeline, type Order } from "./orders";
import { SEED_ORDERS } from "./seed-orders";

describe("getOrderById", () => {
  it("returns the demo order for a known id", async () => {
    const order = await getOrderById("demo-1001");
    assert.equal(order?.cardName, "Charizard ex");
    assert.equal(order?.printLabel, "Holo");
    assert.equal(order?.status, "delivered");
    assert.equal(order?.role, "bought");
    assert.equal(order?.isDemo, true);
  });

  it("returns null for an unknown id", async () => {
    assert.equal(await getOrderById("no-such-order"), null);
    assert.equal(await getOrderById(""), null);
  });
});

describe("seed order shape", () => {
  it("every demo order has a unique id and a consistent breakdown", () => {
    const ids = new Set<string>();
    for (const order of SEED_ORDERS) {
      assert.equal(ids.has(order.id), false, `duplicate id ${order.id}`);
      ids.add(order.id);
      assert.equal(order.breakdown.itemCents, order.priceCents);
      assert.ok(order.breakdown.totalCents >= order.breakdown.itemCents);
      // Demo rows record no shipping, fee or tax — the breakdown shows
      // "—" for those, never an invented number.
      assert.equal(order.breakdown.shippingCents, null);
      assert.equal(order.breakdown.feesCents, null);
      assert.equal(order.breakdown.taxCents, null);
      assert.equal(order.shipping.trackingNumber, null);
      assert.equal(order.paymentMethod, null);
    }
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
    isDemo: false,
  };
}

describe("orderTimeline", () => {
  it("delivered: every step done", async () => {
    const order = await getOrderById("demo-1001");
    assert.ok(order);
    assert.deepEqual(orderTimeline(order), [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "done" },
      { label: "Shipped", state: "done" },
      { label: "Delivered", state: "done" },
    ]);
  });

  it("shipped: delivered still pending", async () => {
    const order = await getOrderById("demo-1002");
    assert.ok(order);
    assert.deepEqual(orderTimeline(order), [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "done" },
      { label: "Shipped", state: "done" },
      { label: "Delivered", state: "pending" },
    ]);
  });

  it("refunded: ordered → refunded, no delivered step", async () => {
    const order = await getOrderById("demo-1004");
    assert.ok(order);
    assert.deepEqual(orderTimeline(order), [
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
