import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { computeSellerFeedback, type SellerFeedback } from "@/lib/seller-feedback";
import { SellerFeedbackChips } from "./seller-feedback-chips";

function html(feedback: SellerFeedback, sellerId = "148966559056920577"): string {
  return renderToStaticMarkup(<SellerFeedbackChips feedback={feedback} sellerId={sellerId} />);
}

test("Dan's live case: one tight row — 100% positive, 1 feedback, 10-year account, linked to the detail page", () => {
  const out = html(computeSellerFeedback({ completedSales: 1, disputes: 0, refunds: 0 }, 3650));
  assert.match(out, /100% positive feedback · 1 feedback/);
  assert.match(out, /Account 10\+ years old/);
  assert.match(out, /href="\/sellers\/148966559056920577\/feedback"/);
  // One flex row of chips, and no tier language anywhere — no band
  // chip, no "?" explainer, no points.
  assert.match(out, /flex flex-wrap items-center gap-1\.5/);
  assert.doesNotMatch(out, /Reputation|Building trust|Trusted|tier|points|\?/i);
});

test("a brand-new seller says plainly there is no feedback yet", () => {
  const out = html(computeSellerFeedback({ completedSales: 0, disputes: 0, refunds: 0 }, null));
  assert.match(out, /No feedback yet/);
  assert.doesNotMatch(out, /Account /);
  assert.doesNotMatch(out, /100%/);
});

test("disputes show in the percent, not as their own chip", () => {
  const out = html(computeSellerFeedback({ completedSales: 5, disputes: 1, refunds: 2 }, 400));
  assert.match(out, /83\.3% positive feedback · 6 feedback/);
  assert.match(out, /Account 1\+ years old/);
  assert.doesNotMatch(out, /dispute|refund/i);
});
