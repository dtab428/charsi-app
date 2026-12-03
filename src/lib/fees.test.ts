import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeFee } from "./fees";

describe("computeFee", () => {
  it("returns a zero fee and the full price to the seller", () => {
    assert.deepEqual(computeFee({ finalCents: 75000, buyerId: "buyer-1", sellerId: "seller-1" }), {
      feeCents: 0,
      sellerReceivesCents: 75000,
    });
  });

  it("holds at zero for a small amount and a large amount", () => {
    assert.equal(computeFee({ finalCents: 50, buyerId: "b", sellerId: "s" }).feeCents, 0);
    assert.equal(computeFee({ finalCents: 100000, buyerId: "b", sellerId: "s" }).sellerReceivesCents, 100000);
  });
});
