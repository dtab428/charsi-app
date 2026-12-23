import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeFee, PLATFORM_FEE_BPS } from "./fees";

describe("computeFee", () => {
  it("the take is 1% (decided Dec 22: $19/mo server sub + 1% per sale)", () => {
    assert.equal(PLATFORM_FEE_BPS, 100);
    assert.deepEqual(computeFee({ finalCents: 75000, buyerId: "buyer-1", sellerId: "seller-1" }), {
      feeCents: 750,
      sellerReceivesCents: 74250,
    });
  });

  it("rounds to the nearest cent — a $0.50 sale takes 1¢, a $1,000 sale takes $10", () => {
    assert.equal(computeFee({ finalCents: 50, buyerId: "b", sellerId: "s" }).feeCents, 1);
    assert.equal(computeFee({ finalCents: 50, buyerId: "b", sellerId: "s" }).sellerReceivesCents, 49);
    assert.equal(computeFee({ finalCents: 100000, buyerId: "b", sellerId: "s" }).feeCents, 1000);
    assert.equal(computeFee({ finalCents: 100000, buyerId: "b", sellerId: "s" }).sellerReceivesCents, 99000);
  });

  it("never takes more than the sale or goes negative", () => {
    assert.deepEqual(computeFee({ finalCents: 0, buyerId: "b", sellerId: "s" }), { feeCents: 0, sellerReceivesCents: 0 });
    assert.deepEqual(computeFee({ finalCents: 1, buyerId: "b", sellerId: "s" }), { feeCents: 0, sellerReceivesCents: 1 });
  });
});
