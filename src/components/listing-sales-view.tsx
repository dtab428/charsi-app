"use client";

import { useState } from "react";
import { sourceLabel, type CompSummary } from "@/lib/comp-engine";
import { ebaySoldItemUrl } from "@/lib/ebay-links";
import { money, quoteDate } from "@/lib/format";
import { gradeScopeLabel } from "@/lib/grade-scope";
import { dealForPrice, provenanceLabel, saleRowLabel } from "@/lib/market-value";
import type { PriceSaleRow } from "@/lib/price-history";
import { Tooltip } from "./tooltip";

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
 * alongside it on the card page, never instead of it. Every recorded
 * sale for the scope renders — never a silent cap: the count the
 * summary carries is the count of rows shown.
 *
 * The % of market value for this listing's own price shows here too —
 * and it hides with the estimate: when the surviving sales disagree
 * by multiples (§34.4) there is no estimate anywhere, so no % and no
 * band either, only the range and the reason.
 */

/** The honest no-data line, verbatim wherever a card+grade has no recorded sales yet (Dan Dec 25 ~04:27am). One source — the sales lists, the card-page graded panel, and the collection tiles all render this same copy. Never blame a feed, never say a graded copy can't be valued. The heading is the whole visible line (Dan Dec 25 ~3:11pm — the paragraph is too much on every card); the body lives one tap/hover away in a tooltip. */
export const NO_RECORDED_SALES_HEADING = "No sales recorded yet.";
export const NO_RECORDED_SALES_BODY =
  "Charsi collects sales gradually, hottest cards first, so this card may simply not have been covered yet — that doesn't mean it never sells.";

export function ListingSalesView({
  scope,
  summary,
  sales,
  priceCents,
  ebayHref,
}: {
  /** Grade scope the sales are for, e.g. "PSA-8" or "raw". */
  scope: string;
  /** Comp summary for the print + grade, or null when nothing is stored. */
  summary: CompSummary | null;
  /** Stored sales for the print + grade, oldest first (getPriceSales order). */
  sales: PriceSaleRow[];
  /** This listing's live price, cents — the current bid on an auction. Null for a priceless listing. */
  priceCents: number | null;
  /** Discreet link out to the same card+grade's sold listings on eBay,
      rendered in the footer only — never its own section, never a
      replacement for the rows. Null when the caller cannot build it. */
  ebayHref?: string | null;
}) {
  const label = gradeScopeLabel(scope);
  const newestFirst = [...sales].reverse();
  // Venue tabs (Dan Dec 25 ~2:28pm): the source filter left the top of
  // the card page — it lives here now, on the table itself, so a reader
  // can tab to just the eBay sales. Only when more than one venue is
  // present; a single-venue list has nothing to filter, and the venue
  // already rides on each row. Tabs carry counts; "All" is the default.
  const venues: { venue: string; count: number }[] = [];
  for (const sale of newestFirst) {
    const venue = sourceLabel(sale.source);
    const found = venues.find((entry) => entry.venue === venue);
    if (found) found.count += 1;
    else venues.push({ venue, count: 1 });
  }
  const [venue, setVenue] = useState<string | null>(null);
  const shown = venue == null ? newestFirst : newestFirst.filter((sale) => sourceLabel(sale.source) === venue);
  const deal = dealForPrice(priceCents, summary);
  // Cardboard Terminal model (Dec 25, slice 4): every card page says
  // when its sales were last updated and how many sales it is built
  // on in the last 30 days. The date is the newest recorded sale for
  // this card+grade, the count is stored rows in the window — both
  // from the summary, never from a feed. Shown whenever there are
  // sales, estimate or no estimate; a dateless series shows the
  // count alone instead of inventing a date.
  const lastUpdated = summary?.newestSoldAt ? quoteDate(summary.newestSoldAt) : null;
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
      {summary && summary.saleCount > 0 ? (
        <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-xs text-[#b3a694]">
          <span>
            {lastUpdated ? `Last updated ${lastUpdated} · ` : ""}
            {summary.recent30dCount} sale{summary.recent30dCount === 1 ? "" : "s"} in the last 30 days
          </span>
          <Tooltip label="What does this mean?">
            Last updated is the newest recorded sale for this card and grade. The 30-day count is how many recorded sales fall in the last 30 days.
          </Tooltip>
        </p>
      ) : null}
      {newestFirst.length > 0 ? (
        <>
          {venues.length > 1 ? (
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter sales by venue">
              <button
                type="button"
                aria-pressed={venue == null}
                onClick={() => setVenue(null)}
                className={`rounded-full border px-2.5 py-1 text-xs ${venue == null ? "border-[#d4a574] bg-[#d4a574]/20 text-[#f3ecdf]" : "border-white/15 text-[#b3a694] hover:text-[#f3ecdf]"}`}
              >
                All · {newestFirst.length}
              </button>
              {venues.map((entry) => (
                <button
                  key={entry.venue}
                  type="button"
                  aria-pressed={venue === entry.venue}
                  onClick={() => setVenue(entry.venue)}
                  className={`rounded-full border px-2.5 py-1 text-xs ${venue === entry.venue ? "border-[#d4a574] bg-[#d4a574]/20 text-[#f3ecdf]" : "border-white/15 text-[#b3a694] hover:text-[#f3ecdf]"}`}
                >
                  {entry.venue} · {entry.count}
                </button>
              ))}
            </div>
          ) : null}
          <ul className="mt-3 flex flex-col gap-1.5">
            {shown.map((sale) => {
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
                    <a href={ebaySoldItemUrl(sale.url) ?? sale.url} target="_blank" rel="noreferrer" className="hover:underline">
                      {line}
                    </a>
                  ) : (
                    line
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="mt-1 text-sm leading-relaxed text-[#f3ecdf]">
          {NO_RECORDED_SALES_HEADING} <Tooltip label="Why no sales yet?">{NO_RECORDED_SALES_BODY}</Tooltip>
        </p>
      )}
      {newestFirst.length > 0 ? (
        <>
          <p className="mt-3 text-xs text-[#b3a694]">
            <a href="https://www.soldcomps.io" className="text-[#ecd0ab] hover:underline">
              Sold data by SoldComps.io
            </a>
            {ebayHref ? (
              <>
                {" · "}
                <a href={ebayHref} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                  See on eBay
                </a>
              </>
            ) : null}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[#b3a694]">Sold prices are what past listings ended at — not a guaranteed price.</p>
        </>
      ) : null}
    </section>
  );
}
