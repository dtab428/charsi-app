import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  canVerifyListing,
  descriptionContainsCode,
  generateVerificationCode,
  isVerificationExpired,
  verificationExpiresAt,
  verifyListing,
  type VerificationCheck,
} from "./ebay-verify";

const CODE = "CHARSI-K7M2QX";

describe("generateVerificationCode", () => {
  it("is CHARSI- plus 6 unambiguous alphanumerics", () => {
    for (let i = 0; i < 50; i += 1) {
      const code = generateVerificationCode();
      assert.match(code, /^CHARSI-[A-Z2-9]{6}$/);
      // The unambiguous-charset rule is about the generated body, not
      // the fixed CHARSI- prefix (which itself contains an I).
      assert.ok(!/[01IO]/.test(code.slice("CHARSI-".length)), `code ${code} uses an ambiguous character`);
    }
  });
  it("generates distinct codes", () => {
    const codes = new Set(Array.from({ length: 100 }, () => generateVerificationCode()));
    assert.equal(codes.size, 100);
  });
});

describe("verificationExpiresAt / isVerificationExpired", () => {
  it("expires 7 days after issue", () => {
    assert.equal(verificationExpiresAt("2026-12-01T00:00:00.000Z"), "2026-12-08T00:00:00.000Z");
    assert.equal(isVerificationExpired("2026-12-01T00:00:00.000Z", new Date("2026-12-07T23:59:59.000Z")), false);
    assert.equal(isVerificationExpired("2026-12-01T00:00:00.000Z", new Date("2026-12-08T00:00:00.000Z")), true);
    assert.equal(isVerificationExpired("2026-12-01T00:00:00.000Z", new Date("2026-12-20T00:00:00.000Z")), true);
  });
  it("treats an unreadable timestamp as expired", () => {
    assert.equal(isVerificationExpired("not a date"), true);
  });
});

describe("descriptionContainsCode", () => {
  it("matches the code in plain text", () => {
    assert.equal(descriptionContainsCode("Pokemon card, near mint. CHARSI-K7M2QX", CODE), true);
  });
  it("matches case-insensitively", () => {
    assert.equal(descriptionContainsCode("charsi-k7m2qx — verify me", CODE), true);
    assert.equal(descriptionContainsCode("Charsi-K7m2qx", CODE), true);
  });
  it("matches inside eBay's HTML description", () => {
    assert.equal(descriptionContainsCode("<p>Pokemon card</p><p>Verify: <b>CHARSI-K7M2QX</b></p>", CODE), true);
  });
  it("matches next to punctuation", () => {
    assert.equal(descriptionContainsCode("(CHARSI-K7M2QX)", CODE), true);
    assert.equal(descriptionContainsCode("code: CHARSI-K7M2QX.", CODE), true);
  });
  it("does not match when the code is absent", () => {
    assert.equal(descriptionContainsCode("Pokemon card, near mint. No code here.", CODE), false);
    assert.equal(descriptionContainsCode("CHARSI-AAAAAA", CODE), false);
  });
  it("does not match when the code is a substring of a longer word", () => {
    assert.equal(descriptionContainsCode("XCHARSI-K7M2QX", CODE), false);
    assert.equal(descriptionContainsCode("CHARSI-K7M2QXX", CODE), false);
    assert.equal(descriptionContainsCode("ACHARSI-K7M2QX9", CODE), false);
  });
  it("does not match an empty or missing description", () => {
    assert.equal(descriptionContainsCode("", CODE), false);
    assert.equal(descriptionContainsCode(null, CODE), false);
    assert.equal(descriptionContainsCode(undefined, CODE), false);
    assert.equal(descriptionContainsCode("CHARSI-K7M2QX", ""), false);
  });
  it("never searches the title — only the description is passed in", () => {
    // The route only ever hands verifyListing the description field;
    // a code sitting in the title alone is a miss by construction.
    assert.equal(descriptionContainsCode("Dragonite Fossil 4/62 Holo", CODE), false);
  });
});

describe("canVerifyListing (the route's ownership guard)", () => {
  const listing = { sellerId: "discord-1", source: "ebay", originRef: "https://www.ebay.com/itm/800991024997" };
  it("allows the seller of an eBay import", () => {
    assert.equal(canVerifyListing(listing, "discord-1"), null);
  });
  it("rejects anyone who isn't the seller", () => {
    const blocked = canVerifyListing(listing, "discord-2");
    assert.equal(blocked?.status, 403);
    assert.match(blocked?.error ?? "", /isn’t yours/);
  });
  it("rejects non-eBay listings", () => {
    const blocked = canVerifyListing({ ...listing, source: "charsi" }, "discord-1");
    assert.equal(blocked?.status, 422);
    assert.match(blocked?.error ?? "", /Only listings imported from eBay/);
  });
  it("rejects listings with no eBay link left", () => {
    const blocked = canVerifyListing({ ...listing, originRef: null }, "discord-1");
    assert.equal(blocked?.status, 422);
    assert.match(blocked?.error ?? "", /isn’t linked/);
  });
});

describe("verifyListing (the route's check, mocked fetch)", () => {
  const realFetch = globalThis.fetch;
  let description: string | null = null;
  let itemStatus = 200;
  let lastUrl = "";

  before(() => {
    process.env.EBAY_CLIENT_ID = "test-client-id";
    process.env.EBAY_CLIENT_SECRET = "test-client-secret";
    globalThis.fetch = (async (url: string) => {
      lastUrl = url;
      if (typeof url === "string" && url.includes("/identity/v1/oauth2/token")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "test-token", expires_in: 3600 }) };
      }
      return {
        ok: itemStatus >= 200 && itemStatus < 300,
        status: itemStatus,
        json: async () => ({
          itemId: "v1|800991024997|0",
          title: "Dragonite Fossil 4/62 Holo Pokemon Card",
          seller: { username: "seller1" },
          price: { value: "300.00", currency: "USD" },
          image: { imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg" },
          condition: "Used",
          localizedAspects: [],
          buyingOptions: ["FIXED_PRICE"],
          itemWebUrl: "https://www.ebay.com/itm/800991024997",
          description,
        }),
      };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  const listing = { source: "ebay", originRef: "https://www.ebay.com/itm/800991024997" };

  it("asks eBay for the description with fieldgroups=PRODUCT", async () => {
    description = "CHARSI-K7M2QX";
    itemStatus = 200;
    const outcome: VerificationCheck = await verifyListing(listing, CODE);
    assert.equal(outcome, "matched");
    assert.match(lastUrl, /fieldgroups=PRODUCT/);
  });

  it("matches when the code is in the description", async () => {
    description = "<p>Near mint Dragonite.</p><p>Charsi verification: charsi-k7m2qx</p>";
    assert.equal(await verifyListing(listing, CODE), "matched");
  });

  it("misses when the code is not in the description", async () => {
    description = "<p>Near mint Dragonite. No code here.</p>";
    assert.equal(await verifyListing(listing, CODE), "not-found");
  });

  it("misses when the eBay listing ended", async () => {
    itemStatus = 404;
    assert.equal(await verifyListing(listing, CODE), "not-found");
    itemStatus = 200;
  });

  it("reports no-description when eBay returns none", async () => {
    description = null;
    assert.equal(await verifyListing(listing, CODE), "no-description");
    description = "CHARSI-K7M2QX";
  });

  it("reports not-ebay for a non-eBay listing", async () => {
    assert.equal(await verifyListing({ source: "charsi", originRef: null }, CODE), "not-ebay");
    assert.equal(await verifyListing({ source: "ebay", originRef: "https://example.com/itm/1" }, CODE), "not-ebay");
  });
});
