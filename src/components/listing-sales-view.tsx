import type { CompSummary } from "@/lib/comp-engine";
import { money } from "@/lib/format";
import { gradeScopeLabel } from "@/lib/grade-scope";
import { dealForPrice, provenanceLabel, saleRowLabel } from "@/lib/market-value";
import type { PriceSaleRow } from "@/lib/price-history";

/**
 * Recent sales, pure presentational half (slice 18C, spec §34.7): data
 * in, markup out, so tests render every state without a database.
 * Lives in its own module — instead of listing-sales.tsx — because the
 * card page's graded panel is a client component, and listing-sales.tsx
 * imports the server-only price-history module (pg has no browser
 * build). Everything imported here is client-safe.
 *
 * The list is the primary view (Alt / PriceCharting): one row per
 * sale, source + sale type + price + date, newest first, with charts
 * alongside it on the card page, never instead of it.
 *
 * The % of market value for this listing's own price shows here too —
 * and it hides with the estimate: when the surviving sales disagree
 * by multiples (§34.4) there is no estimate anywhere, so no % and no
 * band either, only the range and the reason.
 */

/** The honest no-data line, verbatim wherever a card+grade has no recorded sales yet (Dan Dec 25 ~04:27am). One source — the sales lists, the card-page graded panel, and the collection tiles all render this same copy. Never blame a feed, never say a graded copy can't be valued. */
export const NO_RECORDED_SALES_HEADING = "No sales recorded yet.";
export const NO_RECORDED_SALES_BODY =
  "Charsi collects sales gradually, hottest cards first, so this card may simply not have been covered yet — that doesn't mean it never sells.";

const MAX_SALES_SHOWN = 10;

export function ListingSalesView({
  scope,
  summary,
  sales,
  priceCents,
}: {
  /** Grade scope the sales are for, e.g. "PSA-8" or "raw". */
  scope: string;
  /** Comp summary for the print + grade, or null when nothing is stored. */
  summary: CompSummary | null;
  /** Stored sales for the print + grade, oldest first (getPriceSales order). */
  sales: PriceSaleRow[];
  /** This listing's live price, cents — the current bid on an auction. Null for a priceless listing. */
  priceCents: number | null;
}) {
  const label = gradeScopeLabel(scope);
  const newestFirst = [...sales].reverse().slice(0, MAX_SALES_SHOWN);
  const deal = dealForPrice(priceCents, summary);
  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Recent sales · {label}</h3>
      {summary && summary.medianCents != null ? (
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-serif text-2xl text-[#f3ecdf]">Comp estimate {money(summary.medianCents / 100, "USD")}</span>
          <span className="text-sm text-[#b3a694]">
            median · {summary.saleCount} sale{summary.saleCount === 1 ? "" : "s"}
            {summary.lowCents != null && summary.highCents != null ? ` · ${money(summary.lowCents / 100, "USD")}–${money(summary.highCents / 100, "USD")}` : ""}
          </span>
          {summary.thinMarket ? <span className="text-xs text-[#b3a694]">Thin market — few recent sales</span> : null}
        </p>
      ) : summary && summary.estimateHidden ? (
        <p className="text-sm leading-relaxed text-[#f3ecdf]">
          Recorded sales disagree too much for a comp estimate
          {summary.lowCents != null && summary.highCents != null ? (
            <>
              {" "}
              — {money(summary.lowCents / 100, "USD")}–{money(summary.highCents / 100, "USD")} across {summary.saleCount} sale
              {summary.saleCount === 1 ? "" : "s"}
            </>
          ) : null}
          . No estimate, no % — the sales are not one market.
        </p>
      ) : null}
      {deal && priceCents != null ? (
        <p className="mt-1 text-sm text-[#f3ecdf]">
          This listing: {deal.band === "under" ? "Under value" : deal.band === "over" ? "Over value" : "At value"} · {deal.pct}% of market value · market{" "}
          {money(deal.marketCents / 100, "USD")}
        </p>
      ) : null}
      {newestFirst.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-1.5">
          {newestFirst.map((sale) => {
            const provenance = provenanceLabel(sale.provenance);
            const line = (
              <>
                <span className="text-sm text-[#f3ecdf]">{saleRowLabel(sale)}</span>
                {sale.verified ? <span className="ml-2 rounded-full border border-[#9dc89a]/40 bg-[#22301f] px-2 py-0.5 text-[11px] text-[#bfe3b8]">✓ Verified</span> : null}
                {provenance ? <span className="ml-2 text-xs text-[#b3a694]">{provenance}</span> : null}
              </>
            );
            return (
              <li key={sale.itemId} className="flex flex-wrap items-baseline gap-x-2">
                {sale.url ? (
                  <a href={sale.url} target="_blank" rel="noreferrer" className="hover:underline">
                    {line}
                  </a>
                ) : (
                  line
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          <p className="mt-1 text-sm leading-relaxed text-[#f3ecdf]">{NO_RECORDED_SALES_HEADING}</p>
          <p className="mt-1 text-sm leading-relaxed text-[#b3a694]">{NO_RECORDED_SALES_BODY}</p>
        </>
      )}
      {newestFirst.length > 0 ? (
        <>
          <p className="mt-3 text-xs text-[#b3a694]">
            <a href="https://www.soldcomps.io" className="text-[#ecd0ab] hover:underline">
              Sold data by SoldComps.io
            </a>
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[#b3a694]">Sold prices are what past listings ended at — not a guaranteed price.</p>
        </>
      ) : null}
    </section>
  );
}
