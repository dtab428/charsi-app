import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { dbConfigured } from "./db";
import {
  clearListingVerificationHandlers,
  isCounterfeitDetectionEnabled,
  onListingCreated,
  registerListingVerificationHandler,
  unregisterListingVerificationHandler,
  type ListingVerificationEvent,
} from "./listing-verification";
import { createListing, getVerificationInfo } from "./marketplace-store";
import type { PublicListing } from "./marketplace";

// Slice 19 — CV counterfeit-detection seam (spec §18.3 + §19.3).
// Tests mock nothing live: the flag and hook are pure, the store reads
// are best-effort, and the createListing half skips cleanly without
// DATABASE_URL (same rule as the other store suites).
const HAS_DB = dbConfigured();

function fakeListing(overrides: Partial<PublicListing> = {}): PublicListing {
  return {
    id: "listing-1",
    sellerId: "seller-1",
    sellerName: "Seller",
    sellerAvatar: null,
    cardId: "fossil-4",
    printSlug: "1st-edition-holo",
    kind: "raw",
    company: null,
    grade: null,
    wear: "near-mint",
    quantity: 1,
    priceCents: 5000,
    currency: "USD",
    notes: "",
    status: "active",
    listingType: "fixed",
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    currentBidderName: null,
    photos: ["https://public.blob.vercel-storage.com/listings/a.jpg"],
    certNumber: null,
    source: "charsi",
    originRef: null,
    origin: "manual",
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    card: null,
    printLabel: "1st Edition Holo",
    ...overrides,
  };
}

describe("isCounterfeitDetectionEnabled — the seam ships OFF", () => {
  it("is off when the flag is unset", () => {
    assert.equal(isCounterfeitDetectionEnabled({}), false);
  });

  it("is on for 'true' and '1' (case-insensitive, whitespace tolerated)", () => {
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "true" }), true);
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "TRUE" }), true);
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: " True " }), true);
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "1" }), true);
  });

  it("is off for 'false', '0', 'yes', and empty", () => {
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "false" }), false);
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "0" }), false);
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "yes" }), false);
    assert.equal(isCounterfeitDetectionEnabled({ CHARSI_CV_DETECTION_ENABLED: "" }), false);
  });
});

describe("onListingCreated — the single creation hook", () => {
  it("with the flag OFF a registered handler is never called", () => {
    clearListingVerificationHandlers();
    const seen: ListingVerificationEvent[] = [];
    registerListingVerificationHandler((event) => {
      seen.push(event);
    });
    try {
      onListingCreated(fakeListing(), {});
      assert.equal(seen.length, 0);
    } finally {
      clearListingVerificationHandlers();
    }
  });

  it("with the flag ON and no handler registered it is a no-op and never throws", () => {
    clearListingVerificationHandlers();
    assert.equal(onListingCreated(fakeListing(), { CHARSI_CV_DETECTION_ENABLED: "true" }), undefined);
  });

  it("with the flag ON a registered handler is called exactly once, with the listing's routing facts", () => {
    clearListingVerificationHandlers();
    const seen: ListingVerificationEvent[] = [];
    registerListingVerificationHandler((event) => {
      seen.push(event);
    });
    try {
      onListingCreated(fakeListing({ id: "listing-9", cardId: "base-4", status: "draft", source: "discord", origin: "auto" }), {
        CHARSI_CV_DETECTION_ENABLED: "true",
      });
      assert.equal(seen.length, 1);
      assert.deepEqual(seen[0], {
        listingId: "listing-9",
        cardId: "base-4",
        status: "draft",
        source: "discord",
        origin: "auto",
      });
    } finally {
      clearListingVerificationHandlers();
    }
  });

  it("fires once per listing, not once per handler registration or per read", () => {
    clearListingVerificationHandlers();
    const seen: ListingVerificationEvent[] = [];
    registerListingVerificationHandler((event) => {
      seen.push(event);
    });
    try {
      const env = { CHARSI_CV_DETECTION_ENABLED: "true" };
      onListingCreated(fakeListing({ id: "listing-a" }), env);
      onListingCreated(fakeListing({ id: "listing-b" }), env);
      assert.equal(seen.length, 2);
      assert.deepEqual(
        seen.map((event) => event.listingId),
        ["listing-a", "listing-b"],
      );
    } finally {
      clearListingVerificationHandlers();
    }
  });

  it("a throwing handler never breaks the hook, and later handlers still run", () => {
    clearListingVerificationHandlers();
    const seen: ListingVerificationEvent[] = [];
    registerListingVerificationHandler(() => {
      throw new Error("detector exploded");
    });
    registerListingVerificationHandler((event) => {
      seen.push(event);
    });
    try {
      assert.doesNotThrow(() =>
        onListingCreated(fakeListing(), { CHARSI_CV_DETECTION_ENABLED: "true" }),
      );
      assert.equal(seen.length, 1);
    } finally {
      clearListingVerificationHandlers();
    }
  });

  it("a rejecting async handler never throws and never becomes an unhandled rejection", async () => {
    clearListingVerificationHandlers();
    registerListingVerificationHandler(async () => {
      throw new Error("async detector failed");
    });
    try {
      assert.doesNotThrow(() =>
        onListingCreated(fakeListing(), { CHARSI_CV_DETECTION_ENABLED: "true" }),
      );
      // Let the swallowed rejection settle — an unhandled rejection
      // would fail the runner.
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      clearListingVerificationHandlers();
    }
  });

  it("unregistering a handler stops it; clearing removes all of them", () => {
    clearListingVerificationHandlers();
    const seen: ListingVerificationEvent[] = [];
    const handler = (event: ListingVerificationEvent) => {
      seen.push(event);
    };
    const env = { CHARSI_CV_DETECTION_ENABLED: "true" };
    registerListingVerificationHandler(handler);
    onListingCreated(fakeListing(), env);
    unregisterListingVerificationHandler(handler);
    onListingCreated(fakeListing(), env);
    assert.equal(seen.length, 1);
    registerListingVerificationHandler(handler);
    clearListingVerificationHandlers();
    onListingCreated(fakeListing(), env);
    assert.equal(seen.length, 1);
  });
});

describe("getVerificationInfo — pre-026 fallback", () => {
  it("returns null instead of throwing when the read fails (no DB here; same catch covers a missing column pre-026)", async () => {
    // No DATABASE_URL in the sandbox, so the read throws
    // DatabaseUnavailableError and the best-effort reader answers null
    // — exactly what a pre-026 database (missing columns, 42703) gets.
    assert.equal(await getVerificationInfo("listing-1"), null);
  });
});

describe("createListing fires the hook once per creation", () => {
  test(
    "flag ON: one creation fires the handler exactly once, and the new listing's verification fields are unset",
    { skip: !HAS_DB },
    async () => {
      clearListingVerificationHandlers();
      const seen: ListingVerificationEvent[] = [];
      registerListingVerificationHandler((event) => {
        seen.push(event);
      });
      const previous = process.env.CHARSI_CV_DETECTION_ENABLED;
      process.env.CHARSI_CV_DETECTION_ENABLED = "true";
      try {
        const listing = await createListing({
          sellerId: "seller-1",
          sellerName: "Seller",
          sellerAvatar: null,
          cardId: "fossil-4",
          printSlug: "1st-edition-holo",
          kind: "raw",
          company: null,
          grade: null,
          wear: "near-mint",
          quantity: 1,
          priceCents: 5000,
          notes: "",
          photos: ["https://public.blob.vercel-storage.com/listings/a.jpg"],
          certNumber: null,
        });
        assert.equal(seen.length, 1);
        assert.equal(seen[0]?.listingId, listing.id);
        assert.equal(seen[0]?.cardId, "fossil-4");
        // New fields default to unset on creation — null/absent, never
        // a verdict.
        assert.equal(listing.verificationStatus, undefined);
        assert.equal(listing.verificationScore, undefined);
      } finally {
        if (previous === undefined) delete process.env.CHARSI_CV_DETECTION_ENABLED;
        else process.env.CHARSI_CV_DETECTION_ENABLED = previous;
        clearListingVerificationHandlers();
      }
    },
  );

  test(
    "flag OFF: a creation fires nothing, even with a handler registered",
    { skip: !HAS_DB },
    async () => {
      clearListingVerificationHandlers();
      const seen: ListingVerificationEvent[] = [];
      registerListingVerificationHandler((event) => {
        seen.push(event);
      });
      const previous = process.env.CHARSI_CV_DETECTION_ENABLED;
      delete process.env.CHARSI_CV_DETECTION_ENABLED;
      try {
        await createListing({
          sellerId: "seller-1",
          sellerName: "Seller",
          sellerAvatar: null,
          cardId: "fossil-4",
          printSlug: "1st-edition-holo",
          kind: "raw",
          company: null,
          grade: null,
          wear: "near-mint",
          quantity: 1,
          priceCents: 5000,
          notes: "",
          photos: ["https://public.blob.vercel-storage.com/listings/a.jpg"],
          certNumber: null,
        });
        assert.equal(seen.length, 0);
      } finally {
        if (previous !== undefined) process.env.CHARSI_CV_DETECTION_ENABLED = previous;
        clearListingVerificationHandlers();
      }
    },
  );
});
