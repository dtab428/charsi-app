import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyCouponToPrice,
  computeCouponDiscount,
  couponUsability,
  normalizeCouponCode,
  validateCouponInput,
  type Coupon,
} from "./coupons";

function coupon(overrides: Partial<Coupon> = {}): Coupon {
  return {
    id: "coupon-id",
    sellerId: "seller-id",
    code: "WELCOME10",
    kind: "percent",
    amount: 10,
    expiresAt: null,
    usageLimit: null,
    usedCount: 0,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("normalizeCouponCode", () => {
  it("trims and uppercases", () => {
    assert.equal(normalizeCouponCode("  welcome10 "), "WELCOME10");
  });
});

describe("validateCouponInput", () => {
  it("accepts a percent coupon and a fixed coupon", () => {
    assert.equal(validateCouponInput({ code: "WELCOME10", kind: "percent", amount: 10 }), null);
    assert.equal(validateCouponInput({ code: "FIVE-OFF", kind: "fixed", amount: 500 }), null);
  });

  it("rejects short codes, bad kinds, and out-of-range amounts", () => {
    assert.match(validateCouponInput({ code: "AB", kind: "percent", amount: 10 }) ?? "", /3–32/);
    assert.match(validateCouponInput({ code: "OK-CODE", kind: "percent", amount: 101 }) ?? "", /100/);
    assert.match(validateCouponInput({ code: "OK-CODE", kind: "fixed", amount: 0 }) ?? "", /above zero/);
  });

  it("rejects a past expiry and a zero usage limit", () => {
    assert.match(validateCouponInput({ code: "OK-CODE", kind: "percent", amount: 10, expiresAt: "2020-01-01" }) ?? "", /future/);
    assert.match(validateCouponInput({ code: "OK-CODE", kind: "percent", amount: 10, usageLimit: 0 }) ?? "", /above zero/);
  });
});

describe("couponUsability", () => {
  const now = new Date("2026-12-22T12:00:00Z");

  it("is usable when nothing has expired or run out", () => {
    assert.equal(couponUsability(coupon(), now), null);
  });

  it("reports an expired coupon", () => {
    assert.match(couponUsability(coupon({ expiresAt: "2026-12-21T00:00:00Z" }), now) ?? "", /expired/);
  });

  it("reports a coupon that hit its usage limit", () => {
    assert.match(couponUsability(coupon({ usageLimit: 2, usedCount: 2 }), now) ?? "", /used up/);
    assert.equal(couponUsability(coupon({ usageLimit: 2, usedCount: 1 }), now), null);
  });
});

describe("computeCouponDiscount", () => {
  it("takes a percent off, rounding down", () => {
    assert.equal(computeCouponDiscount({ kind: "percent", amount: 10 }, 10005), 1000);
    assert.equal(computeCouponDiscount({ kind: "percent", amount: 100 }, 10000), 9950);
  });

  it("takes a fixed amount off but never below $0.50", () => {
    assert.equal(computeCouponDiscount({ kind: "fixed", amount: 500 }, 10000), 500);
    assert.equal(computeCouponDiscount({ kind: "fixed", amount: 99999 }, 10000), 9950);
  });

  it("takes nothing off a price at or below the $0.50 floor", () => {
    assert.equal(computeCouponDiscount({ kind: "percent", amount: 50 }, 50), 0);
  });
});

describe("applyCouponToPrice", () => {
  const now = new Date("2026-12-22T12:00:00Z");

  it("applies a valid coupon", () => {
    const applied = applyCouponToPrice(coupon(), 10000, now);
    assert.deepEqual(applied, { discountCents: 1000, finalCents: 9000 });
  });

  it("refuses an expired coupon", () => {
    const applied = applyCouponToPrice(coupon({ expiresAt: "2026-12-21T00:00:00Z" }), 10000, now);
    assert.equal("error" in applied && applied.error, "That coupon has expired.");
  });

  it("refuses a coupon over its usage limit", () => {
    const applied = applyCouponToPrice(coupon({ usageLimit: 1, usedCount: 1 }), 10000, now);
    assert.equal("error" in applied && applied.error, "That coupon has been used up.");
  });

  it("refuses a coupon that takes nothing off", () => {
    const applied = applyCouponToPrice(coupon({ kind: "fixed", amount: 500 }), 50, now);
    assert.ok("error" in applied);
  });
});
