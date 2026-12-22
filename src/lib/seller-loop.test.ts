import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSellerInterestEmbed,
  buildSellerSignupLink,
  isSafeNextPath,
  isUnclaimedDiscordDraft,
  landingPath,
  notifySellerOfInterest,
  pendingTransactionPath,
  sharedGuildIds,
  type SellerInterestInput,
} from "./seller-loop";

// Zero-friction seller notification loop (slice 17, spec §18.2 +
// §26 B): an unregistered Discord seller's draft gets buyer
// interest, the bot DMs the seller with the details + a one-click
// Discord sign-up link, and the seller lands on the pending
// transaction. Tests mock Discord/fetch/DB — nothing here hits
// Discord live.

const OFFER_ID = "00000000-0000-4000-8000-000000000001";
const LISTING_ID = "00000000-0000-4000-8000-000000000002";
const SELLER_ID = "111111111111111111";
const BUYER_ID = "222222222222222222";
const OTHER_SELLER_ID = "333333333333333333";

function offerInput(overrides: Partial<SellerInterestInput> = {}): SellerInterestInput {
  return {
    listingId: LISTING_ID,
    sellerId: SELLER_ID,
    cardLabel: "Karen's Umbreon · Holo Rare",
    priceCents: 180_000,
    kind: "offer",
    refId: OFFER_ID,
    buyerId: BUYER_ID,
    buyerName: "Dan",
    buyerMessage: "Would you take this? Can pay today.",
    listingUrl: `https://charsi-app.vercel.app/listings/${LISTING_ID}`,
    signupUrl: `https://charsi-app.vercel.app/api/auth/discord?next=%2Flistings%2F${LISTING_ID}%3Foffer%3D${OFFER_ID}`,
    ...overrides,
  };
}

describe("isSafeNextPath", () => {
  it("accepts same-origin listing and account paths", () => {
    assert.equal(isSafeNextPath(`/listings/${LISTING_ID}?offer=${OFFER_ID}`), true);
    assert.equal(isSafeNextPath(`/listings/${LISTING_ID}?pending=purchase`), true);
    assert.equal(isSafeNextPath("/account/orders/abc"), true);
    assert.equal(isSafeNextPath("/?signin=ok"), true);
  });

  it("rejects absolute urls, protocol-relative paths, and schemes", () => {
    assert.equal(isSafeNextPath("https://evil.example/listings/abc"), false);
    assert.equal(isSafeNextPath("//evil.example/listings/abc"), false);
    assert.equal(isSafeNextPath("javascript:alert(1)"), false);
    assert.equal(isSafeNextPath("/\\evil.example"), false);
    assert.equal(isSafeNextPath(""), false);
    assert.equal(isSafeNextPath(undefined), false);
    assert.equal(isSafeNextPath(null), false);
    assert.equal(isSafeNextPath(42), false);
  });
});

describe("landingPath", () => {
  it("lands on the validated next path", () => {
    assert.equal(landingPath(`/listings/${LISTING_ID}?offer=${OFFER_ID}`), `/listings/${LISTING_ID}?offer=${OFFER_ID}`);
  });

  it("falls back to home with the sign-in flag when next is unsafe or missing", () => {
    assert.equal(landingPath("https://evil.example/x"), "/?signin=ok");
    assert.equal(landingPath(undefined), "/?signin=ok");
  });
});

describe("pendingTransactionPath", () => {
  it("lands an offer on the listing with the offer named", () => {
    assert.equal(
      pendingTransactionPath(LISTING_ID, { kind: "offer", offerId: OFFER_ID }),
      `/listings/${LISTING_ID}?offer=${OFFER_ID}`,
    );
  });

  it("lands a purchase attempt on the listing with the pending flag", () => {
    assert.equal(pendingTransactionPath(LISTING_ID, { kind: "purchase" }), `/listings/${LISTING_ID}?pending=purchase`);
  });
});

describe("buildSellerSignupLink", () => {
  it("points at the Discord authorize route with the pending transaction as next", () => {
    const link = buildSellerSignupLink("https://charsi-app.vercel.app/", `/listings/${LISTING_ID}?offer=${OFFER_ID}`);
    assert.equal(
      link,
      `https://charsi-app.vercel.app/api/auth/discord?next=%2Flistings%2F${LISTING_ID}%3Foffer%3D${OFFER_ID}`,
    );
  });
});

describe("isUnclaimedDiscordDraft", () => {
  it("fires only for a Discord draft", () => {
    assert.equal(isUnclaimedDiscordDraft({ status: "draft", source: "discord" }), true);
    assert.equal(isUnclaimedDiscordDraft({ status: "active", source: "discord" }), false);
    assert.equal(isUnclaimedDiscordDraft({ status: "draft", source: "reddit" }), false);
    assert.equal(isUnclaimedDiscordDraft({ status: "draft", source: "charsi" }), false);
  });
});

describe("sharedGuildIds", () => {
  it("intersects the user's guilds with the enlisted servers, deduped", () => {
    assert.deepEqual(
      sharedGuildIds(["111111111111111111", "222222222222222222", "222222222222222222", "not-an-id"], ["222222222222222222", "333333333333333333"]),
      ["222222222222222222"],
    );
  });

  it("is empty when the user shares no enlisted server", () => {
    assert.deepEqual(sharedGuildIds(["111111111111111111"], ["222222222222222222"]), []);
  });
});

describe("buildSellerInterestEmbed", () => {
  it("an offer DM shows the card, the offer, the buyer, and the sign-up link — no sign-up wall first", () => {
    const embed = buildSellerInterestEmbed(offerInput());
    assert.match(embed.title ?? "", /offer/);
    assert.match(embed.description ?? "", /Karen's Umbreon/);
    assert.match(embed.description ?? "", /\$1800\.00/);
    assert.match(embed.description ?? "", /Dan/);
    assert.match(embed.description ?? "", /Would you take this/);
    assert.match(embed.description ?? "", /api\/auth\/discord\?next=/);
    assert.match(embed.description ?? "", /Nothing is sold until you say so/);
  });

  it("a purchase DM says the buyer could not pay yet and names payout setup", () => {
    const embed = buildSellerInterestEmbed(
      offerInput({ kind: "purchase", refId: `${LISTING_ID}:${BUYER_ID}`, buyerMessage: null }),
    );
    assert.match(embed.title ?? "", /tried to buy/);
    assert.match(embed.description ?? "", /couldn't pay yet/);
    assert.match(embed.description ?? "", /payout setup/);
    assert.doesNotMatch(embed.description ?? "", /Their note/);
  });

  it("never includes buyer contact details", () => {
    const embed = buildSellerInterestEmbed(offerInput());
    assert.doesNotMatch(embed.description ?? "", /@/);
    assert.doesNotMatch(embed.description ?? "", /discord\.com\/users/);
  });
});

describe("notifySellerOfInterest", () => {
  function deps(overrides: {
    isRegistered?: (sellerId: string) => Promise<boolean | null>;
    send?: (userId: string, embeds: { description?: string }[]) => Promise<{ configured: boolean; ok: boolean; error?: string }>;
  } = {}) {
    const sentTo: string[] = [];
    const claimed = new Set<string>();
    const released: string[] = [];
    return {
      sentTo,
      claimed,
      released,
      deps: {
        isRegistered: overrides.isRegistered ?? (async () => false),
        claimPing: async (input: SellerInterestInput) => {
          const key = `${input.kind}:${input.refId}`;
          if (claimed.has(key)) return false;
          claimed.add(key);
          return true;
        },
        releasePing: async (input: SellerInterestInput) => {
          released.push(`${input.kind}:${input.refId}`);
          claimed.delete(`${input.kind}:${input.refId}`);
        },
        send:
          overrides.send ??
          (async (userId: string) => {
            sentTo.push(userId);
            return { configured: true, ok: true };
          }),
      },
    };
  }

  it("DMs the listing's own seller once per offer", async () => {
    const { sentTo, deps: d } = deps();
    const result = await notifySellerOfInterest(offerInput(), d);
    assert.equal(result.sent, true);
    assert.deepEqual(sentTo, [SELLER_ID]);
  });

  it("never DMs another seller", async () => {
    const { sentTo, deps: d } = deps();
    await notifySellerOfInterest(offerInput({ sellerId: OTHER_SELLER_ID }), d);
    assert.deepEqual(sentTo, [OTHER_SELLER_ID]);
    assert.ok(!sentTo.includes(SELLER_ID));
  });

  it("sends only once per offer — a second call for the same offer is already-sent", async () => {
    const { sentTo, deps: d } = deps();
    assert.equal((await notifySellerOfInterest(offerInput(), d)).sent, true);
    const second = await notifySellerOfInterest(offerInput(), d);
    assert.equal(second.sent, false);
    assert.equal(second.reason, "already-sent");
    assert.equal(sentTo.length, 1);
  });

  it("does not DM a registered seller", async () => {
    const { sentTo, deps: d } = deps({ isRegistered: async () => true });
    const result = await notifySellerOfInterest(offerInput(), d);
    assert.equal(result.sent, false);
    assert.equal(result.reason, "registered");
    assert.equal(sentTo.length, 0);
  });

  it("does not DM when registration is unknown — never guess", async () => {
    const { sentTo, deps: d } = deps({ isRegistered: async () => null });
    const result = await notifySellerOfInterest(offerInput(), d);
    assert.equal(result.sent, false);
    assert.equal(result.reason, "unknown-seller");
    assert.equal(sentTo.length, 0);
  });

  it("does not throw when the DM fails, and releases the ping so a later attempt can retry", async () => {
    const { released, deps: d } = deps({
      send: async () => ({ configured: true, ok: false, error: "Discord would not let the bot DM this user (DMs closed or the bot blocked)." }),
    });
    const result = await notifySellerOfInterest(offerInput(), d);
    assert.equal(result.sent, false);
    assert.equal(result.reason, "failed");
    assert.deepEqual(released, [`offer:${OFFER_ID}`]);
  });

  it("does not throw when the bot is not configured", async () => {
    const { sentTo, deps: d } = deps({ send: async () => ({ configured: false, ok: false }) });
    const result = await notifySellerOfInterest(offerInput(), d);
    assert.equal(result.sent, false);
    assert.equal(result.reason, "not-configured");
    assert.equal(sentTo.length, 0);
  });

  it("a purchase attempt pings once per listing per buyer", async () => {
    const { sentTo, deps: d } = deps();
    const purchase = offerInput({ kind: "purchase", refId: `${LISTING_ID}:${BUYER_ID}`, buyerMessage: null });
    assert.equal((await notifySellerOfInterest(purchase, d)).sent, true);
    assert.equal((await notifySellerOfInterest(purchase, d)).reason, "already-sent");
    assert.equal(sentTo.length, 1);
  });
});
