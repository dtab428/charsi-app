import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectionEntry } from "./collection-store";
import {
  buildWishlistDigest,
  decodeDigestRemoveButtonId,
  encodeDigestRemoveButtonId,
  isDigestDue,
  parseDigestCadence,
  type DigestCadence,
} from "./wishlist-digest";

function entry(overrides: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    id: "entry-1",
    cardId: "ex8-22",
    kind: "graded",
    company: "PSA",
    grade: "8",
    printing: "reverse-holo",
    wear: null,
    quantity: 1,
    addedAt: 1000,
    ...overrides,
  };
}

const ORIGIN = "https://charsi-app.vercel.app";
const USER = "148966559056920577";

test("parseDigestCadence only lets monthly through; everything else is weekly", () => {
  assert.equal(parseDigestCadence("monthly"), "monthly");
  assert.equal(parseDigestCadence("weekly"), "weekly");
  assert.equal(parseDigestCadence("daily"), "weekly");
  assert.equal(parseDigestCadence(undefined), "weekly");
  assert.equal(parseDigestCadence(null), "weekly");
});

test("isDigestDue: off means never, never-sent means due, cadence must fully elapse", () => {
  const base = { digestEnabled: true, digestCadence: "weekly" as DigestCadence, digestLastSentAt: null };
  assert.equal(isDigestDue({ ...base, digestEnabled: false }), false);
  assert.equal(isDigestDue(base, new Date("2026-12-25T08:00:00.000Z")), true);
  assert.equal(isDigestDue({ ...base, digestLastSentAt: "2026-12-19T08:00:00.000Z" }, new Date("2026-12-25T08:00:00.000Z")), false);
  assert.equal(isDigestDue({ ...base, digestLastSentAt: "2026-12-18T08:00:00.000Z" }, new Date("2026-12-25T08:00:00.000Z")), true);
  assert.equal(isDigestDue({ ...base, digestCadence: "monthly", digestLastSentAt: "2026-11-27T08:00:00.000Z" }, new Date("2026-12-25T08:00:00.000Z")), false);
  assert.equal(isDigestDue({ ...base, digestCadence: "monthly", digestLastSentAt: "2026-11-25T08:00:00.000Z" }, new Date("2026-12-25T08:00:00.000Z")), true);
  assert.equal(isDigestDue({ ...base, digestLastSentAt: "not-a-date" }), true);
});

test("isDigestDue accepts the exact row shape listDigestEnabledUsers returns", () => {
  // Regression: the cron passes the row straight through, so the row
  // must carry digestEnabled — without it the check reads undefined
  // and the digest would never send to anyone.
  const row = { userId: USER, digestEnabled: true as const, digestCadence: "weekly" as const, digestLastSentAt: null };
  assert.equal(isDigestDue(row), true);
});

test("buildWishlistDigest is null for an empty wishlist", () => {
  assert.equal(buildWishlistDigest([], USER, ORIGIN), null);
});

test("buildWishlistDigest names the real count and the most recent cards, in English", () => {
  const digest = buildWishlistDigest(
    [
      entry({ id: "old", addedAt: 1000 }),
      entry({ id: "mid", cardId: "ex10-111", grade: "8.5", printing: null, addedAt: 2000 }),
      entry({ id: "new", cardId: "ja-corocoro-shining-151", grade: "8", printing: null, addedAt: 3000 }),
      entry({ id: "ghost", cardId: "not-a-card", addedAt: 4000 }),
    ],
    USER,
    ORIGIN,
  );
  assert.ok(digest);
  assert.equal(digest.total, 4);
  assert.match(digest.content, /you've still got 4 cards you're hunting for/);
  assert.match(digest.content, /still looking\?/);
  // Most recently added first; the unknown card is counted but never named.
  assert.equal(digest.cards.length, 3);
  assert.equal(digest.cards[0].entryId, "new");
  assert.match(digest.cards[0].title, /Shining Mew/);
  assert.doesNotMatch(digest.cards[0].title, /ひかるミュウ/);
  assert.equal(digest.cards[1].entryId, "mid");
  assert.equal(digest.cards[2].entryId, "old");
  // One embed per named card, with set/number/grade fields and a thumbnail — no price anywhere.
  assert.equal(digest.embeds.length, 3);
  assert.match(digest.embeds[0].title ?? "", /Shining Mew/);
  assert.ok(digest.embeds[0].thumbnail?.url);
  assert.ok(digest.embeds[0].fields?.some((field) => field.name === "Grade" && field.value === "PSA 8"));
  assert.doesNotMatch(JSON.stringify(digest.embeds), /\$/);
  // The last embed says the quiet part out loud: instant alerts haven't changed.
  assert.match(digest.embeds[2].footer?.text ?? "", /instant alerts haven't changed/);
});

test("buildWishlistDigest carries link buttons and one Remove button per named card", () => {
  const digest = buildWishlistDigest([entry(), entry({ id: "entry-2", cardId: "ex10-111", grade: "8.5", printing: null, addedAt: 2000 })], USER, ORIGIN);
  assert.ok(digest);
  const flat = digest.components.flatMap((row) => row.components ?? []);
  const links = flat.filter((button) => button.style === 5);
  assert.equal(links.length, 2);
  assert.equal(links[0].url, `${ORIGIN}/wishlist`);
  assert.equal(links[1].url, `${ORIGIN}/`);
  const removes = flat.filter((button) => button.style === 4);
  assert.equal(removes.length, 2);
  assert.match(removes[0].label ?? "", /^Remove /);
  const decoded = decodeDigestRemoveButtonId(removes[0].custom_id ?? "");
  assert.deepEqual(decoded, { entryId: "entry-2", userId: USER });
});

test("digest remove button ids round-trip and reject anyone else's", () => {
  const id = encodeDigestRemoveButtonId("entry-9", USER);
  assert.deepEqual(decodeDigestRemoveButtonId(id), { entryId: "entry-9", userId: USER });
  assert.equal(decodeDigestRemoveButtonId("digest-rm:entry-9:111"), null);
  assert.equal(decodeDigestRemoveButtonId("digest-rm:entry-9"), null);
  assert.equal(decodeDigestRemoveButtonId("f:ex8-22:holo:148966559056920577"), null);
  assert.equal(decodeDigestRemoveButtonId("x".repeat(101)), null);
});
