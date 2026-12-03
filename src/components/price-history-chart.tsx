import { PriceChart } from "@/components/price-chart";
import { getPriceHistory, shortDayLabel } from "@/lib/price-history";

/**
 * Sold-price history for one print, drawn with the existing PriceChart —
 * no new charting dependency. Points come from the cached price_history
 * table only (one median per day, oldest first); the chart grows over
 * time from favorited prints. Renders nothing until at least one history
 * point exists. The linked SoldComps attribution sits in the RecentSolds
 * section directly above this chart.
 */
export async function PriceHistoryChart({ printKey }: { printKey: string }) {
  const rows = await getPriceHistory(printKey);
  if (rows.length === 0) return null;
  return (
    <PriceChart
      title="Sold price history"
      currency="USD"
      points={rows.map((row) => ({ label: shortDayLabel(row.day), value: row.medianCents / 100 }))}
      empty="No sold price history yet."
      note="Median eBay sold price, saved once a day while this print is favorited. Sold data by SoldComps.io."
    />
  );
}
