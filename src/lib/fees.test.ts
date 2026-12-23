import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeFee, PLATFORM_FEE_BPS } from "./fees";

describe("computeFee", () => {
  it("the take is 2% (decided Dec 23: $19/mo server sub + 2% per sale, seller pays)", () => {
    assert.equal(PLATFORM_FEE_BPS, 200);
    assert.deepEqual(computeFee({ finalCents: 75000, buyerId: "buyer-1", sellerId: "seller-1" }), {
      feeCents: 1500,
      sellerReceivesCents: 73500,
    });
  });

  it("the worked examples: a $100 sale takes $2.00, a $1,200 sale takes $24.00", () => {
    assert.deepEqual(computeFee({ finalCents: 10000, buyerId: "b", sellerId: "s" }), {
      feeCents: 200,
      sellerReceivesCents: 9800,
    });
    assert.deepEqual(computeFee({ finalCents: 120000, buyerId: "b", sellerId: "s" }), {
      feeCents: 2400,
      sellerReceivesCents: 117600,
    });
  });

  it("rounds to the nearest cent — a $0.50 sale takes 1¢, a $1,000 sale takes $20", () => {
    assert.equal(computeFee({ finalCents: 50, buyerId: "b", sellerId: "s" }).feeCents, 1);
    assert.equal(computeFee({ finalCents: 50, buyerId: "b", sellerId: "s" }).sellerReceivesCents, 49);
    assert.equal(computeFee({ finalCents: 100000, buyerId: "b", sellerId: "s" }).feeCents, 2000);
    assert.equal(computeFee({ finalCents: 100000, buyerId: "b", sellerId: "s" }).sellerReceivesCents, 98000);
  });

  it("never takes more than the sale or goes negative", () => {
    assert.deepEqual(computeFee({ finalCents: 0, buyerId: "b", sellerId: "s" }), { feeCents: 0, sellerReceivesCents: 0 });
    assert.deepEqual(computeFee({ finalCents: 1, buyerId: "b", sellerId: "s" }), { feeCents: 0, sellerReceivesCents: 1 });
  });
});
