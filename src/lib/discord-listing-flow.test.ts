import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advanceListingFlow,
  createDraftListing,
  createMemoryListingFlowStore,
  detectSellIntent,
  parseListingPrice,
  parseWearReply,
  startListingFlow,
  type DraftSeller,
  type ListingFlowState,
} from "./discord-listing-flow";

// Conversational listing creation (Dan, Dec 25 ~00:07am): one
// question at a time, then a draft via the same createListing the
// site uses. createListing is injected (mocked) so no test writes.

const SELLER: DraftSeller = {
  userId: "user-1",
  sellerName: "Vexius",
  sellerAvatar: null,
  channelId: "1584680973507891260",
  guildId: "1169678288780804176",
  messageId: "msg-1",
};

function stateAt(step: ListingFlowState["step"], overrides: Partial<ListingFlowState> = {}): ListingFlowState {
  return {
    userId: "user-1",
    step,
    cardId: "karens-umbreon",
    cardName: "Karen's Umbreon",
    printSlug: "holo",
    finish: "holo",
    kind: "graded",
    company: "PSA",
    grade: "8",
    wear: null,
    priceCents: 50000,
    photos: [],
    notes: "",
    alternatives: [],
    seller: SELLER,
    startedAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("detectSellIntent", () => {
  it("catches 'I want to make a listing' and 'how do I sell'", () => {
    assert.deepEqual(detectSellIntent("I want to make a listing"), { sell: true, howTo: false });
    assert.deepEqual(detectSellIntent("how do I sell this?"), { sell: true, howTo: true });
    assert.deepEqual(detectSellIntent("I want to sell this"), { sell: true, howTo: false });
    assert.deepEqual(detectSellIntent("list this for me"), { sell: true, howTo: false });
  });

  it("does not fire on a bare 'sell' or a price question", () => {
    assert.equal(detectSellIntent("that sold fast").sell, false);
    assert.equal(detectSellIntent("what's Karen's Umbreon worth?").sell, false);
  });
});

describe("parseListingPrice", () => {
  it("parses dollars and Best Offer", () => {
    assert.deepEqual(parseListingPrice("$500"), { cents: 50000 });
    assert.deepEqual(parseListingPrice("1,250.50"), { cents: 125050 });
    assert.deepEqual(parseListingPrice("best offer"), { bestOffer: true });
    assert.deepEqual(parseListingPrice("obo"), { bestOffer: true });
  });

  it("rejects junk and out-of-range prices", () => {
    assert.equal(parseListingPrice("expensive"), null);
    assert.equal(parseListingPrice("$0.10"), null);
    assert.equal(parseListingPrice("$200000"), null);
  });
});

describe("parseWearReply", () => {
  it("maps condition words to wear codes", () => {
    assert.equal(parseWearReply("near mint"), "NM");
    assert.equal(parseWearReply("lightly played"), "LP");
    assert.equal(parseWearReply("heavily played"), "HP");
  });
});

describe("listing walkthrough", () => {
  it("walks card → condition → grade → price → photos → confirm → draft", async () => {
    const store = createMemoryListingFlowStore();
    const started = startListingFlow(SELLER, null, 1000);
    assert.match(started.reply, /Which card/);
    store.set("user-1", started.state);

    // Card step — the real resolver runs against the catalog.
    let outcome = await advanceListingFlow(store.get("user-1")!, "Karen's Umbreon", [], 2000);
    assert.match(outcome.reply, /graded or raw/);
    assert.equal(outcome.state?.step, "condition");
    store.set("user-1", outcome.state!);

    outcome = await advanceListingFlow(store.get("user-1")!, "graded", [], 3000);
    assert.match(outcome.reply, /grader and grade/);
    store.set("user-1", outcome.state!);

    outcome = await advanceListingFlow(store.get("user-1")!, "PSA 8", [], 4000);
    assert.match(outcome.reply, /What price/);
    store.set("user-1", outcome.state!);

    outcome = await advanceListingFlow(store.get("user-1")!, "$500", [], 5000);
    assert.match(outcome.reply, /photos/);
    store.set("user-1", outcome.state!);

    outcome = await advanceListingFlow(store.get("user-1")!, "skip", [], 6000);
    assert.match(outcome.reply, /Shall I create this as a draft/);
    assert.match(outcome.reply, /\$500\.00/);
    store.set("user-1", outcome.state!);

    // Confirm with a mocked create — the draft lands as status
    // "draft", never active.
    const captured: { input: Record<string, unknown> | null } = { input: null };
    const fakeCreate = (async (input: Record<string, unknown>) => {
      captured.input = input;
      return { id: "listing-9", status: "draft" };
    }) as never;
    outcome = await advanceListingFlow(store.get("user-1")!, "yes", [], 7000, {
      create: fakeCreate,
      snapshot: (async () => null) as never,
    });
    assert.equal(outcome.done, true);
    assert.equal(outcome.state, null);
    assert.match(outcome.reply, /Draft created: .*\/listings\/listing-9/);
    assert.equal(captured.input?.status, "draft");
    assert.equal(captured.input?.source, "discord");
  });

  it("asks again when the card does not resolve", async () => {
    const started = startListingFlow(SELLER, null, 1000);
    const outcome = await advanceListingFlow(started.state, "not a real card xyz", [], 2000);
    assert.match(outcome.reply, /couldn't find a card/);
    assert.equal(outcome.state?.step, "card");
    assert.equal(outcome.done, false);
  });

  it("asks again on a bad price, and accepts Best Offer", async () => {
    const bad = await advanceListingFlow(stateAt("price"), "expensive", [], 2000);
    assert.match(bad.reply, /Give me a price/);
    assert.equal(bad.state?.step, "price");
    const bo = await advanceListingFlow(stateAt("price"), "best offer", [], 2000);
    assert.equal(bo.state?.priceCents, null);
    assert.equal(bo.state?.step, "photos");
  });

  it("collects photo attachments, then moves on with 'done'", async () => {
    const withPhotos = await advanceListingFlow(stateAt("photos"), "", ["https://cdn.discordapp.com/attachments/1/photo.jpg"], 2000);
    assert.match(withPhotos.reply, /Got 1 photo/);
    assert.deepEqual(withPhotos.state?.photos, ["https://cdn.discordapp.com/attachments/1/photo.jpg"]);
    const done = await advanceListingFlow(withPhotos.state!, "done", [], 3000);
    assert.equal(done.state?.step, "confirm");
  });

  it("cancels from any step and drops the flow", async () => {
    const outcome = await advanceListingFlow(stateAt("price"), "cancel", [], 2000);
    assert.equal(outcome.state, null);
    assert.equal(outcome.done, true);
    assert.match(outcome.reply, /Dropped it/);
  });

  it("times out after 30 minutes of inactivity", async () => {
    const outcome = await advanceListingFlow(stateAt("price", { updatedAt: 1000 }), "$500", [], 1000 + 31 * 60 * 1000);
    assert.equal(outcome.state, null);
    assert.match(outcome.reply, /timed out/);
  });

  it("starts with the how-to link for 'how do I sell'", () => {
    const started = startListingFlow(SELLER, "https://charsi-app.vercel.app/listings/new", 1000);
    assert.match(started.reply, /listings\/new/);
    assert.match(started.reply, /Which card/);
  });
});

describe("createDraftListing", () => {
  it("creates a draft (never active) through the injected create", async () => {
    const captured: { input: Record<string, unknown> | null } = { input: null };
    const fakeCreate = (async (input: Record<string, unknown>) => {
      captured.input = input;
      return { id: "listing-9", status: "draft" };
    }) as never;
    const result = await createDraftListing(
      { cardQuery: "Karen's Umbreon", grade: { company: "PSA", grade: "8" }, priceText: "$500", notes: "", seller: SELLER },
      { create: fakeCreate, snapshot: (async () => null) as never },
    );
    assert.equal(result.ok, true);
    assert.equal(captured.input?.status, "draft");
    assert.equal(captured.input?.source, "discord");
    assert.equal(captured.input?.origin, "manual");
    assert.equal(captured.input?.priceCents, 50000);
    assert.equal(captured.input?.sellerId, "user-1");
  });

  it("refuses an unresolvable card without creating anything", async () => {
    let called = false;
    const result = await createDraftListing(
      { cardQuery: "not a real card xyz", grade: null, priceText: "$500", notes: "", seller: SELLER },
      {
        create: (async () => {
          called = true;
          return { id: "x" };
        }) as never,
        snapshot: (async () => null) as never,
      },
    );
    assert.equal(result.ok, false);
    assert.equal(called, false);
  });
});
