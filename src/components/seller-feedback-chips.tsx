"use client";

import Link from "next/link";
import { accountAgeLabel, formatPositivePercent, type SellerFeedback } from "@/lib/seller-feedback";
import { sellerFeedbackHref } from "@/lib/seller-profile";

const CHIP =
  "inline-flex items-center gap-1 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]";

/**
 * The seller feedback facts on a listing page, as one tight chip row
 * right under the seller name (Dec 25, 2026 — Dan: the old
 * reputation line sat too far below the name with too much air
 * between the facts on mobile).
 *
 * eBay-style, from real orders only: the positive-feedback percent
 * and the feedback count, as a link to the seller's feedback detail
 * page where the breakdown lives. A seller with no feedback yet says
 * so plainly — never a made-up 100%. "Account 10+ years old" stays:
 * eBay shows member-since too, and it is standard, not gamification.
 * The feedback score itself rides next to the seller name, eBay-style
 * ("Dan (49)"), rendered by the listing detail, not here.
 */
export function SellerFeedbackChips({ feedback, sellerId }: { feedback: SellerFeedback; sellerId: string }) {
  const age = accountAgeLabel(feedback.accountAgeDays);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Link href={sellerFeedbackHref(sellerId)} className={`${CHIP} hover:border-[#d4a574]`}>
        {feedback.positivePercent == null
          ? "No feedback yet"
          : `${formatPositivePercent(feedback.positivePercent)} positive feedback · ${feedback.feedbackCount} feedback`}
      </Link>
      {age ? <span className={CHIP}>Account {age} old</span> : null}
    </div>
  );
}
