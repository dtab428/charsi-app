import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveSellerProfile, sellerHref } from "./seller-profile";

describe("sellerHref", () => {
  it("points at the seller's public profile page", () => {
    assert.equal(sellerHref("148966559056920577"), "/sellers/148966559056920577");
  });

  it("encodes ids that need it", () => {
    assert.equal(sellerHref("a b/c"), "/sellers/a%20b%2Fc");
  });
});

describe("resolveSellerProfile", () => {
  it("is unknown when neither a users row nor a listing names the seller", () => {
    assert.deepEqual(resolveSellerProfile({ user: null, latestListing: null }), {
      known: false,
      name: "Seller",
      avatarUrl: null,
      memberSince: null,
    });
  });

  it("prefers the users row for name, avatar and member-since", () => {
    assert.deepEqual(
      resolveSellerProfile({
        user: { id: "1", name: "Vexius", avatarUrl: "https://cdn.example/a.png", memberSince: "2026-12-21" },
        latestListing: { sellerName: "Old Name", sellerAvatar: "https://cdn.example/b.png" },
      }),
      { known: true, name: "Vexius", avatarUrl: "https://cdn.example/a.png", memberSince: "2026-12-21" },
    );
  });

  it("falls back to the listing when the users row has a blank name", () => {
    const profile = resolveSellerProfile({
      user: { id: "1", name: "", avatarUrl: null, memberSince: "2026-12-21" },
      latestListing: { sellerName: "Vexius", sellerAvatar: "https://cdn.example/b.png" },
    });
    assert.equal(profile.name, "Vexius");
    assert.equal(profile.avatarUrl, "https://cdn.example/b.png");
    assert.equal(profile.memberSince, "2026-12-21");
  });

  it("knows a never-signed-in seller from their listings, without member-since", () => {
    assert.deepEqual(
      resolveSellerProfile({
        user: null,
        latestListing: { sellerName: "Vexius", sellerAvatar: null },
      }),
      { known: true, name: "Vexius", avatarUrl: null, memberSince: null },
    );
  });
});
