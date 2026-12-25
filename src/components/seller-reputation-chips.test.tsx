import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { computeReputationScore } from "@/lib/reputation-pure";
import { SellerReputationChips } from "./seller-reputation-chips";

function html(score: ReturnType<typeof computeReputationScore>): string {
  return renderToStaticMarkup(<SellerReputationChips score={score} />);
}

test("Dan's live case: one tight row — reputation + band, 1 sale, 10-year account", () => {
  // 1 completed sale (4) + no disputes (30) + 10-year account (15) + no web roles (0) = 49.
  const out = html(computeReputationScore({ completedSales: 1, disputes: 0, refunds: 0, accountAgeDays: 3650, roles: [] }));
  assert.match(out, /Reputation 49 · Building trust/);
  assert.match(out, /1 completed sale/);
  assert.match(out, /Account 10\+ years old/);
  assert.doesNotMatch(out, /dispute/);
  // One flex row of chips, and the band chip carries the "?" explainer trigger.
  assert.match(out, /flex flex-wrap items-center gap-1\.5/);
  assert.match(out, /aria-label="What this reputation band means"/);
});

test("a brand-new seller shows New seller, 0 sales, and no age chip", () => {
  const out = html(computeReputationScore({ completedSales: 0, disputes: 0, refunds: 0, accountAgeDays: null, roles: [] }));
  assert.match(out, /Reputation 30 · New seller/);
  assert.match(out, /0 completed sales/);
  assert.doesNotMatch(out, /Account /);
});

test("disputes and refunds get their own chip", () => {
  const out = html(computeReputationScore({ completedSales: 5, disputes: 1, refunds: 2, accountAgeDays: 400, roles: [] }));
  assert.match(out, /1 dispute · 2 refunds/);
  assert.match(out, /5 completed sales/);
  assert.match(out, /Account 1\+ years old/);
});
