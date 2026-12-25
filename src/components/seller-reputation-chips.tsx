"use client";

import { accountAgeLabel, reputationBandInfo, reputationExplainer, type ReputationScore } from "@/lib/reputation-pure";
import { Tooltip } from "@/components/tooltip";

const CHIP =
  "inline-flex items-center gap-1 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]";

/**
 * The seller trust facts on a listing page, as one tight chip row
 * right under the seller name (Dec 25, 2026 — Dan: the old
 * reputation line sat too far below the name with too much air
 * between the facts on mobile).
 *
 * The band chip carries a tap/hover "?" that explains the band from
 * the real score: which range it is, the four capped parts behind
 * it, and the next tier up. Nothing here invents a threshold — the
 * ranges and the next tier come from reputationBandInfo, and the
 * parts from the score's own breakdown.
 */
export function SellerReputationChips({ score }: { score: ReputationScore }) {
  const info = reputationBandInfo(score.score);
  const explainer = reputationExplainer(score);
  const age = accountAgeLabel(score.accountAgeDays);
  const disputeParts: string[] = [];
  if (score.disputes > 0) disputeParts.push(`${score.disputes} dispute${score.disputes === 1 ? "" : "s"}`);
  if (score.refunds > 0) disputeParts.push(`${score.refunds} refund${score.refunds === 1 ? "" : "s"}`);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={CHIP}>
        Reputation {score.score} · {info.band}
        <Tooltip label="What this reputation band means">
          {explainer.tier}
          <br />
          {explainer.parts}
          <br />
          {explainer.next}
        </Tooltip>
      </span>
      <span className={CHIP}>
        {score.completedSales} completed sale{score.completedSales === 1 ? "" : "s"}
      </span>
      {age ? <span className={CHIP}>Account {age} old</span> : null}
      {disputeParts.length > 0 ? <span className={CHIP}>{disputeParts.join(" · ")}</span> : null}
    </div>
  );
}
