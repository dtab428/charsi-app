import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REFERRER_COOKIE,
  normalizeReferrerId,
  referralLinkForSeller,
  referralListingLink,
  referrerFromCookieHeader,
} from "./referrals";

describe("referralLinkForSeller", () => {
  it("builds a /r/ link for the seller", () => {
    assert.equal(referralLinkForSeller("https://charsi-app.vercel.app", "seller-123"), "https://charsi-app.vercel.app/r/seller-123");
    assert.equal(referralLinkForSeller("https://charsi-app.vercel.app/", "seller-123"), "https://charsi-app.vercel.app/r/seller-123");
  });

  it("builds a listing link carrying the referrer", () => {
    assert.equal(
      referralListingLink("https://charsi-app.vercel.app", "listing-1", "seller-123"),
      "https://charsi-app.vercel.app/listings/listing-1?ref=seller-123",
    );
  });
});

describe("normalizeReferrerId", () => {
  it("keeps a real referrer", () => {
    assert.equal(normalizeReferrerId("seller-123", "buyer-456"), "seller-123");
  });

  it("drops an empty code", () => {
    assert.equal(normalizeReferrerId("", "buyer-456"), null);
    assert.equal(normalizeReferrerId(null, "buyer-456"), null);
    assert.equal(normalizeReferrerId("   ", "buyer-456"), null);
  });

  it("drops a buyer referring themself", () => {
    assert.equal(normalizeReferrerId("buyer-456", "buyer-456"), null);
  });

  it("keeps the seller referring their own sale — that is the normal case", () => {
    assert.equal(normalizeReferrerId("seller-123", "buyer-456"), "seller-123");
  });
});

describe("referrerFromCookieHeader", () => {
  it("reads the charsi_ref cookie", () => {
    assert.equal(referrerFromCookieHeader(`other=1; ${REFERRER_COOKIE}=seller-123; x=y`), "seller-123");
    assert.equal(referrerFromCookieHeader(`${REFERRER_COOKIE}=seller%2D123`), "seller-123");
  });

  it("returns null without the cookie", () => {
    assert.equal(referrerFromCookieHeader("other=1"), null);
    assert.equal(referrerFromCookieHeader(null), null);
  });
});
