import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isMissingUniqueConstraintError } from "./db";
import { canTransitionOrder, hasSampleOrdersForUser } from "./order-store";

describe("isMissingUniqueConstraintError", () => {
  it("matches only Postgres 42P10 — the pre-054 missing composite constraint", () => {
    assert.equal(isMissingUniqueConstraintError({ code: "42P10" }), true);
    assert.equal(isMissingUniqueConstraintError({ code: "42P01" }), false);
    assert.equal(isMissingUniqueConstraintError({ code: "23505" }), false);
    assert.equal(isMissingUniqueConstraintError(new Error("boom")), false);
    assert.equal(isMissingUniqueConstraintError(null), false);
  });
});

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

describe("hasSampleOrdersForUser", () => {
  it("returns false when the database is not set up", async () => {
    assert.equal(await hasSampleOrdersForUser("nobody"), false);
  });
});
