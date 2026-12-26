"use client";

import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { sourceLabel, type CompSummary } from "@/lib/comp-engine";
import { ebaySoldItemUrl } from "@/lib/ebay-links";
import { money, quoteDate } from "@/lib/format";
import { gradeScopeLabel } from "@/lib/grade-scope";
import { dealForPrice } from "@/lib/market-value";
import type { PriceSaleRow } from "@/lib/price-history";
import { MarketplaceMark, MarketplaceSprite } from "./marketplace-logos";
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
 * sale, price first, then the marketplace mark and the date, newest
 * first, with charts alongside it on the card page, never instead of
 * it. Every recorded sale for the scope renders — never a silent cap:
 * the count the summary carries is the count of rows shown.
 *
 * Rows never repeat the word "sale" — these are obviously sales —
 * and never carry per-row provenance: where the data came from is
 * stated ONCE, in the panel's "i" tooltip. Attribution in the
 * footer names only sources actually present in the rows shown.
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

/** The sale-type tag on a row: only the distinction that matters.
 * Auctions and accepted offers read differently from a fixed price,
 * so they keep a small tag; a fixed-price row needs none — and the
 * word "sale" never appears, on any row. */
function saleTypeTag(saleType: string | null | undefined): string | null {
  const type = (saleType ?? "").toLowerCase();
  if (type.includes("auction")) return "auction";
  if (type.includes("best_offer")) return "best offer";
  return null;
}

/** The checkmark's own explanation, verbatim (Dan Dec 25 ~11:12pm):
 * the word "Verified" invited "verified vs what?", so a verified
 * row carries a small green checkmark and nothing else — the
 * explanation lives one tap away on the checkmark itself. Rows
 * without the checkmark show nothing extra; the panel's "i"
 * tooltip still explains it once. */
export const VERIFIED_CHECKMARK_TOOLTIP =
  "We triple-checked this sale: the grading cert number is on file, the all-in price was confirmed, and we opened the source page. A sale without a checkmark is still a real completed sale — it just has one source behind it instead of three.";

/** The panel's one "i" tooltip: where the sales came from, stated
 * once — never per row. Manual-seed rows were hand-assembled from
 * public archives; live-collected rows came from Charsi's own
 * tracker. Either way the numbers live in Charsi's own database
 * now, and each row links to where its sale was recorded. Exported
 * for the copy tests — the tooltip itself renders it closed. */
export function sourcesTooltipBody(allManualSeed: boolean): ReactNode {
  return (
    <>
      {allManualSeed
        ? "Charsi's own sales records. Most were hand-assembled from public archives — CardTrack, PSA's auction prices, Gempire, TCGX, and PokeDealFinder — because eBay's own sold pages disappear after about 90 days. Each row links to where that sale was recorded."
        : "Charsi's own sales records — collected live by Charsi's tracker and hand-assembled from public archives. Each row links to where that sale was recorded."}{" "}
      ✓ Verified means the cert number is on file, the all-in price was confirmed, and the source page was opened. A row without the badge is still a
      real completed sale — it just has a single source behind it.
    </>
  );
}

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
  // Attribution is honest or absent: SoldComps is credited only when
  // at least one row actually shown came through it. A panel of
  // manual-seed rows credits nobody in the footer — the tooltip
  // above already says where those came from.
  const hasSoldComps = shown.some((sale) => sale.source === "soldcomps");
  const allManualSeed = newestFirst.length > 0 && newestFirst.every((sale) => sale.provenance === "manual-seed");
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
      <MarketplaceSprite />
      <h3 className="mb-2 flex items-center gap-1.5 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
        Recent sales · {label}
        {newestFirst.length > 0 ? <Tooltip label="About these sales">{sourcesTooltipBody(allManualSeed)}</Tooltip> : null}
      </h3>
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
          <ul className="mt-3 flex flex-col gap-2">
            {shown.map((sale) => {
              const typeTag = saleTypeTag(sale.saleType);
              const date = quoteDate(sale.soldAt) ?? "date unknown";
              // One glanceable line: price first, then the mark and the
              // date; a verified sale carries a small green checkmark
              // at the right edge — no word, no pill. The checkmark is
              // a button, so it sits OUTSIDE the row link: a button
              // inside an anchor would navigate when tapped. The date
              // is the only shrinkable piece, so a long price can never
              // push the row off the panel at 390px.
              const left = (
                <>
                  <span className="shrink-0 text-[15px] font-semibold text-[#f3ecdf] group-hover:underline">
                    {money(sale.priceCents / 100, "USD")}
                  </span>
                  <MarketplaceMark source={sale.source} />
                  <span className="min-w-0 truncate text-xs text-[#b3a694]">{date}</span>
                  {typeTag ? <span className="shrink-0 text-[11px] whitespace-nowrap text-[#b3a694]">{typeTag}</span> : null}
                </>
              );
              const check = sale.verified ? (
                <span className="ml-auto shrink-0">
                  <Tooltip label="What this checkmark means" trigger={<Check className="size-4 text-[#bfe3b8]" aria-hidden />}>
                    {VERIFIED_CHECKMARK_TOOLTIP}
                  </Tooltip>
                </span>
              ) : null;
              return (
                <li key={sale.itemId} className="min-w-0">
                  <span className="group flex min-w-0 items-center gap-2">
                    {sale.url ? (
                      <a href={ebaySoldItemUrl(sale.url) ?? sale.url} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 items-center gap-2">
                        {left}
                      </a>
                    ) : (
                      <span className="flex min-w-0 flex-1 items-center gap-2">{left}</span>
                    )}
                    {check}
                  </span>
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
      {newestFirst.length > 0 && (hasSoldComps || ebayHref) ? (
        <p className="mt-3 text-xs text-[#b3a694]">
          {hasSoldComps ? (
            <a href="https://www.soldcomps.io" className="text-[#ecd0ab] hover:underline">
              Sold data by SoldComps.io
            </a>
          ) : null}
          {hasSoldComps && ebayHref ? " · " : null}
          {ebayHref ? (
            <a href={ebayHref} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
              See on eBay
            </a>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
