import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canonicalSaleFromSocial,
  isSoldPost,
  runEbayCollector,
  runRedditCollector,
} from "./social-collectors";
import type { TradePost } from "./reddit";

test("isSoldPost is conservative: only an explicit sold marker counts", () => {
  assert.equal(isSoldPost("[SOLD] Espeon Gold Star PSA 8"), true);
  assert.equal(isSoldPost("[sold] charizard"), true);
  assert.equal(isSoldPost("Sold — Espeon Gold Star"), true);
  assert.equal(isSoldPost("Espeon Gold Star PSA 8 $500"), false);
  assert.equal(isSoldPost("Espeon Gold Star — sold pending payment"), false);
  assert.equal(isSoldPost("[H] Espeon [W] PayPal"), false);
});

test("canonicalSaleFromSocial builds a deduped sale row, graded scope PSA-8", () => {
  const { sale, printKeyValue, scope, cardId } = canonicalSaleFromSocial(
    "reddit",
    "abc123",
    "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/",
    "Espeon Gold Star PSA 8 $500",
    50000,
    "2026-12-25T06:00:00.000Z",
    { cardId: "pop5-16", printSlug: "holo", kind: "graded", company: "PSA", grade: "8", certNumber: null, wear: null },
  );
  assert.equal(sale.itemId, "reddit:abc123");
  assert.equal(sale.source, "reddit");
  assert.equal(sale.allInPriceCents, 50000);
  assert.equal(sale.isGraded, true);
  assert.equal(sale.grader, "PSA");
  assert.equal(sale.verified, false);
  assert.equal(scope, "PSA-8");
  assert.equal(cardId, "pop5-16");
  assert.ok(printKeyValue.includes("pop5-16"));
});

test("canonicalSaleFromSocial: raw sales scope as raw, no cert invented", () => {
  const { sale, scope } = canonicalSaleFromSocial(
    "reddit",
    "x1",
    "https://example.com/x",
    "Raw Espeon $50",
    5000,
    null,
    { cardId: "pop5-16", printSlug: "holo", kind: "raw", company: null, grade: null, certNumber: null, wear: "NM" },
  );
  assert.equal(scope, "raw");
  assert.equal(sale.isGraded, false);
  assert.equal(sale.certNumber, null);
  assert.equal(sale.conditionRaw, "NM");
});

const post = (overrides: Partial<TradePost> = {}): TradePost => ({
  id: "abc123",
  title: "[H] Espeon Gold Star PSA 8 [W] PayPal $500",
  author: "some_user",
  permalink: "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/",
  created: 1766630000,
  pictures: [],
  selftext: "",
  ...overrides,
});

test("runRedditCollector stores finds and records only explicit sold posts as sales", async () => {
  const stored: unknown[] = [];
  const sales: unknown[] = [];
  // Real catalog (local data files): "Espeon Gold Star" resolves to
  // pop5-16, so the [SOLD] one records a sale and the plain listing
  // does not. A sold-looking post with no card match records nothing.
  const outcome = await runRedditCollector({
    fetchPosts: async () => [
      post(),
      post({ id: "sold1", title: "[SOLD] Espeon Gold Star PSA 8 $500", author: "other_user" }),
      post({ id: "nomatch", title: "[SOLD] Some Made Up Card XYZ $10", author: "third_user" }),
    ],
    storeFind: (async (input: unknown) => {
      stored.push(input);
      return { find: null, isNew: true };
    }) as never,
    recordSale: (async () => {
      sales.push(1);
      return { stored: 1, dropped: 0, perSource: { reddit: 1 } };
    }) as never,
  });
  assert.equal(outcome.fetched, 3);
  assert.equal(outcome.newFinds, 3);
  assert.equal(outcome.matched, 2);
  assert.equal(sales.length, 1);
  assert.equal(outcome.salesRecorded, 1);
  assert.equal(outcome.status, "ok");
});

test("runRedditCollector records a wall instead of throwing", async () => {
  const outcome = await runRedditCollector({
    fetchPosts: async () => {
      throw new Error("reddit 429");
    },
  });
  assert.equal(outcome.status, "walled");
  assert.equal(outcome.fetched, 0);
  assert.match(outcome.error ?? "", /429/);
});

test("runEbayCollector collects only connected eBay accounts, capped, with a delay", async () => {
  const delays: number[] = [];
  const outcome = await runEbayCollector(["u1", "u2"], {
    listAccounts: async (userId: string) =>
      userId === "u1"
        ? [{ provider: "ebay", handle: "seller_one", status: "pending" }]
        : [{ provider: "reddit", handle: "some_user", status: "verified" }],
    searchSeller: async (username: string) => {
      assert.equal(username, "seller_one");
      return [
        { itemId: "111", title: "Espeon PSA 8", url: "https://www.ebay.com/itm/111", priceCents: 50000, createdAt: null },
      ];
    },
    storeFind: (async () => ({ find: null, isNew: true })) as never,
    delay: async (ms: number) => {
      delays.push(ms);
    },
  });
  assert.equal(outcome.fetched, 1);
  assert.equal(outcome.newFinds, 1);
  assert.deepEqual(delays, [1000]);
  assert.equal(outcome.status, "ok");
});

test("runEbayCollector without eBay configured reports failed, not a crash", async () => {
  // EBAY_CLIENT_ID is unset in this sandbox, so ebayConfigured() is false.
  const outcome = await runEbayCollector(["u1"], {
    listAccounts: async () => [{ provider: "ebay", handle: "seller_one", status: "verified" }],
  });
  assert.equal(outcome.status, "failed");
  assert.match(outcome.error ?? "", /eBay is not configured/);
});
