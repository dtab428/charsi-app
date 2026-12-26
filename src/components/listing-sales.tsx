import { COMP_WINDOW_DAYS } from "@/lib/comp-engine";
import { getPriceSales, gradeScope } from "@/lib/price-history";
import { printKey } from "@/lib/prints";
import { compSummaryForPrint } from "@/lib/sales-ingest";
import { ListingSalesView } from "./listing-sales-view";

export { ListingSalesView, sourcesTooltipBody, VERIFIED_CHECKMARK_TOOLTIP } from "./listing-sales-view";

/**
 * Recent sales on the listing page (slice 18C, spec §34.7, Dan
 * Dec 24 ~11:43pm): when a listing is for a card we have relevant
 * recorded sales for, the buyer sees them right here — recent sales
 * for that card/grade + the comp estimate — so the buying decision
 * happens with the data in front of them, not on a separate price
 * page. The list is the primary view (Alt / PriceCharting): one row
 * per sale, price first, then the marketplace mark and the date,
 * newest first, with charts alongside it on the card page, never instead of
 * it.
 *
 * ListingSales is the async server wrapper that reads the stored
 * rows; ListingSalesView is the pure presentational half (see
 * listing-sales-view.tsx — it lives there so client components like
 * the card page's graded panel can render it without pulling the
 * server-only price-history module into the browser bundle).
 */

export async function ListingSales({
  cardId,
  printSlug,
  company,
  grade,
  priceCents,
}: {
  cardId: string;
  printSlug: string | null;
  company: string | null;
  grade: string | null;
  priceCents: number | null;
}) {
  const scope = gradeScope(company && grade ? { company, grade } : null);
  const key = printKey(cardId, printSlug ?? "normal");
  const [sales, summary] = await Promise.all([
    getPriceSales(key, scope, COMP_WINDOW_DAYS).catch(() => []),
    compSummaryForPrint(key, scope).catch(() => null),
  ]);
  return <ListingSalesView scope={scope} summary={summary} sales={sales} priceCents={priceCents} />;
}
