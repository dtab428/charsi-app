import { PriceHistoryChartClient, type PriceHistorySeries } from "@/components/price-history-chart-client";
import { compInputFromRow, compSummary, compSummaryLine } from "@/lib/comp-engine";
import { getPriceHistory, getPriceSales, gradeScopeLabel, listHistoryGradeScopes } from "@/lib/price-history";

/**
 * Sold-price history for one print, with a per-grade selector: a daily
 * median line plus one dot per individual sale, on a shared time axis.
 * Points come from the cached price_history / price_sales tables only
 * (one median per day per grade scope, plus the sales the refresh cron
 * already fetched); the chart never calls SoldComps live. Renders
 * nothing until at least one series has a point. A scope with stored
 * sales but no daily median yet still renders — dots alone are data.
 * The linked SoldComps attribution sits in the RecentSolds section
 * directly above this chart.
 *
 * Slice 18 (§31): each scope also carries a one-line sales summary —
 * median by grade, sale count with sources, trend, and the thin-market
 * flag — so a user sees recent sales, the median, and the trend at a
 * glance without hunting (the Alt / PriceCharting bar). Dots already
 * include stored Goldin / Fanatics / Heritage / Charsi rows, since
 * getPriceSales reads every source for the scope.
 */
export async function PriceHistoryChart({ printKey }: { printKey: string }) {
  const scopes = await listHistoryGradeScopes(printKey);
  if (scopes.length === 0) return null;
  const series: PriceHistorySeries[] = [];
  for (const scope of scopes) {
    const [rows, sales] = await Promise.all([getPriceHistory(printKey, scope), getPriceSales(printKey, scope)]);
    const inputs = sales.map((sale) => compInputFromRow(sale)).filter((input): input is NonNullable<typeof input> => input !== null);
    const summary = compSummary(inputs, scope);
    const entry: PriceHistorySeries = {
      scope,
      label: gradeScopeLabel(scope),
      medians: rows.map((row) => ({ day: row.day, value: row.medianCents / 100 })),
      sales: sales
        .filter((sale) => sale.soldAt != null)
        .map((sale) => ({ day: sale.soldAt as string, value: sale.priceCents / 100 })),
      summary: compSummaryLine(summary),
      multiSource: sales.some((sale) => sale.source === "goldin" || sale.source === "fanatics" || sale.source === "heritage" || sale.source === "charsi_internal"),
    };
    if (entry.medians.length > 0 || entry.sales.length > 0) series.push(entry);
  }
  if (series.length === 0) return null;
  return <PriceHistoryChartClient series={series} />;
}
