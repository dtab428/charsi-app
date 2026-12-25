import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decideClaim,
  decideReview,
  draftInputForClaim,
  type SocialFind,
} from "./social-finds";

function find(overrides: Partial<SocialFind> = {}): SocialFind {
  return {
    id: "find-1",
    source: "reddit",
    sourcePostId: "abc123",
    sourceUrl: "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/",
    authorHandle: "some_user",
    authorUserId: null,
    cardId: null,
    title: "Espeon Gold Star PSA 8 $500",
    priceCents: 50000,
    status: "unclaimed",
    claimedBy: null,
    claimedAt: null,
    listingId: null,
    foundAt: "2026-12-25T06:00:00.000Z",
    raw: {},
    ...overrides,
  };
}

test("decideClaim: verified match drafts at once", () => {
  assert.deepEqual(decideClaim(find(), true), { ok: true, mode: "draft" });
});

test("decideClaim: unverified claim waits on Dan, never drafts", () => {
  assert.deepEqual(decideClaim(find(), false), { ok: true, mode: "review" });
});

test("decideClaim: claimed / pending / dismissed finds refuse", () => {
  assert.deepEqual(decideClaim(find({ status: "claimed" }), true), {
    ok: false,
    error: "That find was already claimed.",
  });
  assert.deepEqual(decideClaim(find({ status: "pending_review" }), true), {
    ok: false,
    error: "That claim is already waiting on Dan.",
  });
  assert.deepEqual(decideClaim(find({ status: "dismissed" }), true), {
    ok: false,
    error: "That find can't be claimed.",
  });
});

test("decideReview: only Dan, only pending_review with a claimer", () => {
  assert.deepEqual(decideReview(find({ status: "pending_review", claimedBy: "u1" }), true), { ok: true });
  assert.deepEqual(decideReview(find({ status: "pending_review", claimedBy: "u1" }), false), {
    ok: false,
    error: "Only Dan reviews claims.",
  });
  assert.deepEqual(decideReview(find({ status: "unclaimed" }), true), {
    ok: false,
    error: "That claim isn't waiting on review.",
  });
  assert.deepEqual(decideReview(find({ status: "pending_review", claimedBy: null }), true), {
    ok: false,
    error: "That claim isn't waiting on review.",
  });
});

test("draftInputForClaim: a claimed find drafts under the claimer, source + URL kept", () => {
  const input = draftInputForClaim(
    find({
      cardId: "pop5-16",
      raw: { printSlug: "holo", kind: "graded", company: "PSA", grade: "8", certNumber: "12345678", photos: ["https://i.redd.it/x.jpg"] },
    }),
    { id: "148966559056920577", name: "Dan", avatar: null },
  );
  assert.equal(input.sellerId, "148966559056920577");
  assert.equal(input.cardId, "pop5-16");
  assert.equal(input.status, "draft");
  assert.equal(input.source, "reddit");
  assert.equal(input.origin, "auto");
  assert.equal(input.originRef, "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/");
  assert.equal(input.company, "PSA");
  assert.equal(input.grade, "8");
  assert.deepEqual(input.photos, ["https://i.redd.it/x.jpg"]);
});

test("draftInputForClaim: priceless + unmatched drafts as Best Offer with no card", () => {
  const input = draftInputForClaim(find({ priceCents: null, cardId: null }), {
    id: "u1",
    name: "Dan",
    avatar: null,
  });
  assert.equal(input.priceCents, null);
  assert.equal(input.cardId, null);
  assert.equal(input.kind, "raw");
  assert.equal(input.quantity, 1);
});
