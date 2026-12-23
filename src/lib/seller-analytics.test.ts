import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeSellerStats, emptySellerStats, isCountedSaleStatus, type SellerSaleRow } from "./seller-analytics";

function row(overrides: Partial<SellerSaleRow> & { listingId: string; buyerId: string }): SellerSaleRow {
  return {
    finalCents: 10000,
    discountCents: 0,
    status: "paid",
    couponCode: null,
    ...overrides,
  };
}

describe("isCountedSaleStatus", () => {
  it("counts payment-confirmed sales only", () => {
    assert.equal(isCountedSaleStatus("paid"), true);
    assert.equal(isCountedSaleStatus("shipped"), true);
    assert.equal(isCountedSaleStatus("delivered"), true);
    assert.equal(isCountedSaleStatus("unpaid"), false);
    assert.equal(isCountedSaleStatus("refunded"), false);
    assert.equal(isCountedSaleStatus("cancelled"), false);
    assert.equal(isCountedSaleStatus("disputed"), false);
  });
});

describe("computeSellerStats", () => {
  it("aggregates revenue, orders, products and customers from test orders", () => {
    const stats = computeSellerStats([
      row({ listingId: "l1", buyerId: "b1", finalCents: 10000 }),
      row({ listingId: "l1", buyerId: "b2", finalCents: 20000, status: "shipped" }),
      row({ listingId: "l2", buyerId: "b1", finalCents: 5000, status: "delivered" }),
    ]);
    assert.equal(stats.revenueCents, 35000);
    assert.equal(stats.orderCount, 3);
    assert.equal(stats.productCount, 2);
    assert.equal(stats.customerCount, 2);
    assert.equal(stats.averageOrderCents, 11667);
  });

  it("ignores unpaid, refunded and cancelled orders", () => {
    const stats = computeSellerStats([
      row({ listingId: "l1", buyerId: "b1", finalCents: 10000 }),
      row({ listingId: "l1", buyerId: "b1", finalCents: 10000, status: "unpaid" }),
      row({ listingId: "l2", buyerId: "b2", finalCents: 10000, status: "refunded" }),
      row({ listingId: "l3", buyerId: "b3", finalCents: 10000, status: "cancelled" }),
    ]);
    assert.equal(stats.revenueCents, 10000);
    assert.equal(stats.orderCount, 1);
    assert.equal(stats.productCount, 1);
    assert.equal(stats.customerCount, 1);
  });

  // Referrals no longer come from order rows: attribution happens at
  // sign-up (users.referred_by, migration 025), so there is no
  // referral count on the sale stats anymore — getReferralStats in
  // seller-analytics.ts counts sign-ups and first sales instead.
  it("counts coupon sales and the discount given away", () => {
    const stats = computeSellerStats([
      row({ listingId: "l1", buyerId: "b1", finalCents: 9000, discountCents: 1000, couponCode: "WELCOME10" }),
      row({ listingId: "l2", buyerId: "b2", finalCents: 5000 }),
      row({ listingId: "l3", buyerId: "b3", finalCents: 8000, discountCents: 2000, couponCode: "WELCOME10", status: "unpaid" }),
    ]);
    assert.equal(stats.couponOrderCount, 1);
    assert.equal(stats.couponDiscountCents, 1000);
  });

  it("returns zeros with no sales", () => {
    assert.deepEqual(computeSellerStats([]), emptySellerStats());
  });
});
