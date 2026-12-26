import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountAgeLabel,
  computeSellerFeedback,
  feedbackEmbedField,
  feedbackLine,
  formatPositivePercent,
} from "./seller-feedback";

// Seller feedback, eBay-style (Dec 25, 2026): derived from real
// orders only — no tiers, no bands, no points. A completed sale is
// positive, a disputed order is negative, refunds count neither way.

describe("computeSellerFeedback", () => {
  it("Dan's live case: 1 completed sale, no disputes, 10-year account — 100% · 1 feedback · score 1", () => {
    const feedback = computeSellerFeedback({ completedSales: 1, disputes: 0, refunds: 0 }, 3650);
    assert.equal(feedback.feedbackCount, 1);
    assert.equal(feedback.feedbackScore, 1);
    assert.equal(feedback.positivePercent, 100);
    assert.equal(feedback.accountAgeDays, 3650);
  });

  it("a brand-new seller has no feedback yet — null percent, zero count, zero score", () => {
    const feedback = computeSellerFeedback({ completedSales: 0, disputes: 0, refunds: 0 }, null);
    assert.equal(feedback.feedbackCount, 0);
    assert.equal(feedback.feedbackScore, 0);
    assert.equal(feedback.positivePercent, null);
  });

  it("disputes lower the percent and the score: 5 sales, 1 dispute — 83.3% · 6 feedback · score 4", () => {
    const feedback = computeSellerFeedback({ completedSales: 5, disputes: 1, refunds: 0 }, 400);
    assert.equal(feedback.feedbackCount, 6);
    assert.equal(feedback.feedbackScore, 4);
    assert.equal(feedback.positivePercent, 83.3);
  });

  it("refunds count neither way: 5 sales, 1 dispute, 2 refunds — same percent and score as without refunds", () => {
    const withRefunds = computeSellerFeedback({ completedSales: 5, disputes: 1, refunds: 2 }, 400);
    const withoutRefunds = computeSellerFeedback({ completedSales: 5, disputes: 1, refunds: 0 }, 400);
    assert.equal(withRefunds.positivePercent, withoutRefunds.positivePercent);
    assert.equal(withRefunds.feedbackScore, withoutRefunds.feedbackScore);
    assert.equal(withRefunds.refunds, 2);
  });

  it("floors fractional and negative inputs", () => {
    const feedback = computeSellerFeedback({ completedSales: 2.9, disputes: -1, refunds: 0 }, 30);
    assert.equal(feedback.completedSales, 2);
    assert.equal(feedback.disputes, 0);
    assert.equal(feedback.feedbackCount, 2);
  });
});

describe("formatPositivePercent", () => {
  it("shows whole percents without a decimal and one decimal otherwise", () => {
    assert.equal(formatPositivePercent(100), "100%");
    assert.equal(formatPositivePercent(98.6), "98.6%");
    assert.equal(formatPositivePercent(83.3), "83.3%");
  });
});

describe("feedbackLine", () => {
  it("reads like eBay: percent, count, account age", () => {
    const line = feedbackLine(computeSellerFeedback({ completedSales: 49, disputes: 1, refunds: 0 }, 3650));
    assert.equal(line, "98% positive feedback · 50 feedback · account 10+ years old");
  });

  it("says plainly when there is no feedback yet", () => {
    const line = feedbackLine(computeSellerFeedback({ completedSales: 0, disputes: 0, refunds: 0 }, null));
    assert.equal(line, "No feedback yet");
  });

  it("never mentions a tier, a band, a score out of 100, or points", () => {
    const line = feedbackLine(computeSellerFeedback({ completedSales: 1, disputes: 0, refunds: 0 }, 3650));
    assert.doesNotMatch(line, /reputation|tier|band|building trust|trusted|points/i);
  });
});

describe("feedbackEmbedField", () => {
  it("names the field Seller feedback", () => {
    const field = feedbackEmbedField(computeSellerFeedback({ completedSales: 12, disputes: 0, refunds: 0 }, 400));
    assert.equal(field.name, "Seller feedback");
    assert.equal(field.value, "100% positive feedback · 12 feedback · account 1+ years old");
  });
});

describe("accountAgeLabel", () => {
  it("labels under a month, months, and years", () => {
    assert.equal(accountAgeLabel(null), null);
    assert.equal(accountAgeLabel(10), "under a month");
    assert.equal(accountAgeLabel(90), "3 months");
    assert.equal(accountAgeLabel(3650), "10+ years");
  });
});
