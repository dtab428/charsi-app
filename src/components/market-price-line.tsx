"use client";

import { useCurrency } from "@/components/currency";
import { Skeleton } from "@/components/ui/skeleton";
import type { ListingMarketComp } from "@/lib/market-comp";

/**
 * The listing header's market line (Dec 25): the market price comes
 * from recorded sales for this exact print + grade, so it can never
 * disagree with the sales panel below it.
 *
 * - Sales exist: the aggregate (plain median) with the range, so a
 *   wide spread reads as a wide market — "~" marks the aggregate
 *   approximate when the sales disagree by multiples (§34.4), and
 *   the panel below keeps its own "sales disagree" line.
 * - Genuinely zero recorded sales: "No market price for this
 *   printing yet." — and only then.
 * - Still loading: the skeleton, never a no-data state.
 */
export function MarketPriceLine({ comp }: { comp: ListingMarketComp | null | undefined }) {
  const { dual } = useCurrency();
  if (comp === undefined) {
    return <Skeleton className="h-4 w-56 bg-white/10" aria-label="Loading market price" />;
  }
  if (comp == null || comp.saleCount <= 0 || comp.aggregateCents == null) {
    return <p className="text-sm text-[#b3a694]">No market price for this printing yet.</p>;
  }
  if (comp.saleCount === 1) {
    return (
      <p className="text-sm text-[#b3a694]">
        Market {dual(comp.aggregateCents / 100, "USD")} · 1 sale
      </p>
    );
  }
  const range =
    comp.lowCents != null && comp.highCents != null ? (
      <>
        {" · "}
        {dual(comp.lowCents / 100, "USD")}–{dual(comp.highCents / 100, "USD")}
      </>
    ) : null;
  return (
    <p className="text-sm text-[#b3a694]">
      Market {comp.estimateHidden ? "~" : ""}
      {dual(comp.aggregateCents / 100, "USD")}
      {range} across {comp.saleCount} sales
    </p>
  );
}
