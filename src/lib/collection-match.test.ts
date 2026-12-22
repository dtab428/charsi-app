import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchCollectionEntry, prefillFromCollection } from "./collection-match";
import type { CollectionEntry } from "./collection-store";
import type { ImportMatch } from "./reddit-import";

// Collection match on post (slice 8): the author's own entry pre-fills
// the draft; a card they do not own drafts normally.

function entry(overrides: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    id: "entry-1",
    cardId: "karens-umbreon",
    kind: "graded",
    company: "PSA",
    grade: "8",
    printing: "holo",
    wear: null,
    quantity: 2,
    addedAt: 1_700_000_000,
    certNumber: "12345678",
    slabPhotos: ["https://images.psacard.com/slab.jpg"],
    ...overrides,
  };
}

function match(overrides: Partial<ImportMatch> = {}): ImportMatch {
  return {
    cardId: "karens-umbreon",
    name: "Karen's Umbreon",
    setName: "VS",
    number: "091",
    printedTotal: 141,
    printSlug: "holo",
    kind: "graded",
    company: "PSA",
    grade: "8",
    ...overrides,
  };
}

describe("matchCollectionEntry", () => {
  it("matches the author's graded entry by card + grader + grade", () => {
    assert.equal(matchCollectionEntry([entry()], match())?.id, "entry-1");
  });

  it("returns null when the author does not own the card — the draft still builds", () => {
    assert.equal(matchCollectionEntry([entry({ cardId: "other-card" })], match()), null);
    assert.equal(matchCollectionEntry([], match()), null);
  });

  it("returns null on a grade mismatch — a PSA 9 is not a PSA 8", () => {
    assert.equal(matchCollectionEntry([entry({ grade: "9" })], match()), null);
  });

  it("returns null on a company mismatch", () => {
    assert.equal(matchCollectionEntry([entry({ company: "BGS" })], match()), null);
  });

  it("a raw entry never matches a graded post, and vice versa", () => {
    assert.equal(matchCollectionEntry([entry({ kind: "raw", company: null, grade: null, wear: "NM" })], match()), null);
    assert.equal(matchCollectionEntry([entry()], match({ kind: "raw", company: null, grade: null })), null);
  });

  it("a cert number in the post must agree — different slabs are different copies", () => {
    assert.equal(matchCollectionEntry([entry()], match(), "87654321"), null);
    assert.equal(matchCollectionEntry([entry()], match(), "12345678")?.id, "entry-1");
  });

  it("prefers the entry whose printing matches the post", () => {
    const first = entry({ id: "first", printing: "reverse-holo" });
    const second = entry({ id: "second", printing: "holo" });
    assert.equal(matchCollectionEntry([first, second], match())?.id, "second");
  });
});

describe("prefillFromCollection", () => {
  it("pre-fills grade, company, cert, printing and slab photos", () => {
    const prefill = prefillFromCollection(entry());
    assert.equal(prefill.kind, "graded");
    assert.equal(prefill.company, "PSA");
    assert.equal(prefill.grade, "8");
    assert.equal(prefill.printSlug, "holo");
    assert.equal(prefill.certNumber, "12345678");
    assert.deepEqual(prefill.photos, ["https://images.psacard.com/slab.jpg"]);
  });

  it("a raw entry pre-fills wear and no grading", () => {
    const prefill = prefillFromCollection(entry({ kind: "raw", company: null, grade: null, wear: "LP", certNumber: null, slabPhotos: [] }));
    assert.equal(prefill.kind, "raw");
    assert.equal(prefill.wear, "LP");
    assert.equal(prefill.company, null);
    assert.equal(prefill.certNumber, null);
    assert.deepEqual(prefill.photos, []);
  });
});
