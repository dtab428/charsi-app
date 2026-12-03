import { money, quoteDate } from "@/lib/format";
import { getLatestSold } from "@/lib/price-history";
import { parsePrintKey, printLabel } from "@/lib/prints";
import type { PublicCard } from "@/lib/types";

/**
 * Recent sold prices for one print, from the cached price_history table
 * only — this component never calls SoldComps live; the daily cron does
 * the fetching. Quiet by design: with no cached row (or no database) it
 * shows the empty state instead of a setup notice.
 *
 * Attribution is required wherever sold prices appear: "Sold data by
 * SoldComps.io" with a followed link, plus the note that sold prices are
 * not a guaranteed price. Always show the median and let the reader
 * eyeball the range — a few wrong rows slip into any keyword search.
 */
export async function RecentSolds({ printKey, card }: { printKey: string; card: PublicCard }) {
  const row = await getLatestSold(printKey);
  const slug = parsePrintKey(printKey)?.slug ?? null;
  const label = printLabel(slug);
  // The card is part of this section's contract (printKey + card) even
  // though this render only needs the print key; keep it for callers.
  void card;

  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
        Recent sold prices{label ? ` · ${label}` : ""}
      </h3>
      {row ? (
        <>
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-serif text-2xl text-[#f3ecdf]">{money(row.medianCents / 100, "USD")}</span>
            <span className="text-sm text-[#b3a694]">median · {row.saleCount} sale{row.saleCount === 1 ? "" : "s"}</span>
            <span className="text-xs text-[#b3a694]">as of {quoteDate(row.day) ?? row.day}</span>
          </p>
          {row.p25Cents != null && row.p75Cents != null ? (
            <p className="mt-1 text-sm text-[#f3ecdf]">
              Middle half: {money(row.p25Cents / 100, "USD")} – {money(row.p75Cents / 100, "USD")}
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-sm leading-relaxed text-[#b3a694]">No recent sold data yet — favorite this print to start tracking it.</p>
      )}
      <p className="mt-3 text-xs text-[#b3a694]">
        <a href="https://www.soldcomps.io" className="text-[#ecd0ab] hover:underline">
          Sold data by SoldComps.io
        </a>
      </p>
      <p className="mt-1 text-xs leading-relaxed text-[#b3a694]">Sold prices are what past listings ended at — not a guaranteed price.</p>
    </section>
  );
}
