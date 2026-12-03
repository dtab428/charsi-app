import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getOrderById, orderTimeline } from "./orders";
import { SEED_ORDERS } from "./seed-orders";

describe("getOrderById", () => {
  it("returns the demo order for a known id", () => {
    const order = getOrderById("demo-1001");
    assert.equal(order?.cardName, "Charizard ex");
    assert.equal(order?.printLabel, "Holo");
    assert.equal(order?.status, "delivered");
    assert.equal(order?.role, "bought");
    assert.equal(order?.isDemo, true);
  });

  it("returns null for an unknown id", () => {
    assert.equal(getOrderById("no-such-order"), null);
    assert.equal(getOrderById(""), null);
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

describe("orderTimeline", () => {
  it("delivered: every step done", () => {
    const order = getOrderById("demo-1001");
    assert.ok(order);
    assert.deepEqual(orderTimeline(order), [
      { label: "Ordered", state: "done" },
      { label: "Shipped", state: "done" },
      { label: "Delivered", state: "done" },
    ]);
  });

  it("shipped: delivered still pending", () => {
    const order = getOrderById("demo-1002");
    assert.ok(order);
    assert.deepEqual(orderTimeline(order), [
      { label: "Ordered", state: "done" },
      { label: "Shipped", state: "done" },
      { label: "Delivered", state: "pending" },
    ]);
  });

  it("refunded: ordered → refunded, no delivered step", () => {
    const order = getOrderById("demo-1004");
    assert.ok(order);
    assert.deepEqual(orderTimeline(order), [
      { label: "Ordered", state: "done" },
      { label: "Refunded", state: "done" },
    ]);
  });
});
