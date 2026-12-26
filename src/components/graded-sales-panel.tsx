"use client";

import { useEffect, useState } from "react";
import type { CompSummary } from "@/lib/comp-engine";
import { gradeScope } from "@/lib/grade-scope";
import type { PriceSaleRow } from "@/lib/price-history";
import { printKey } from "@/lib/prints";
import { ListingSalesView } from "./listing-sales-view";

/**
 * The rows fetch, extracted so tests can drive it with a mocked
 * fetch: the URL carries exactly the print + grade scope, and any
 * failure (non-OK, network error) answers empty — the panel shows
 * the honest no-data state, never an error.
 */
export async function fetchGradedSales(printKeyValue: string, scope: string): Promise<{ rows: PriceSaleRow[]; summary: CompSummary | null }> {
  try {
    const response = await fetch(`/api/sales?printKey=${encodeURIComponent(printKeyValue)}&scope=${encodeURIComponent(scope)}`);
    if (!response.ok) return { rows: [], summary: null };
    const payload = (await response.json()) as { rows?: PriceSaleRow[]; summary?: CompSummary | null };
    return { rows: payload?.rows ?? [], summary: payload?.summary ?? null };
  } catch {
    return { rows: [], summary: null };
  }
}
/**
 * The card page's graded view (Dan Dec 25 ~04:46am): when the grade
 * filter is a grading company, the charts are replaced by this panel
 * — Charsi's own recorded sales for exactly this print + grade, with
 * the comp estimate, newest first. No feed-blaming copy: with no
 * recorded sales yet the panel shows the honest no-data state (via
 * ListingSalesView's empty state), never "no free feed publishes
 * graded prices".
 *
 * CardPage is a client component and the grade filter changes
 * client-side, so this fetches GET /api/sales instead of receiving
 * server props. A failed fetch shows the same no-data state — the
 * panel never errors the page.
 */
export function GradedSalesPanel({
  cardId,
  printSlug,
  company,
  grade,
  ebayHref,
}: {
  cardId: string;
  printSlug: string | null;
  company: string;
  grade: string;
  /** Discreet link out to this card+grade's sold listings on eBay,
      rendered in the module footer only. */
  ebayHref?: string | null;
}) {
  const scope = gradeScope({ company, grade });
  const key = printKey(cardId, printSlug ?? "normal");
  const [sales, setSales] = useState<PriceSaleRow[] | null>(null);
  const [summary, setSummary] = useState<CompSummary | null>(null);
  const [refreshQueued, setRefreshQueued] = useState(false);

  useEffect(() => {
    let live = true;
    setRefreshQueued(false);
    void fetchGradedSales(key, scope).then(({ rows, summary: nextSummary }) => {
      if (!live) return;
      setSales(rows);
      setSummary(nextSummary);
    });
    // Slice 3a: ask for a fresh check in parallel, fire-and-forget —
    // never awaited for render, failures swallowed. Stored rows are
    // the display either way; the poll drains the queue within
    // ~15 minutes and the rows appear on the next view. When the ask
    // queues, the empty state says a check is in flight.
    void fetch("/api/sales/ondemand", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ printKey: key, scope, source: "card-page" }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        if (live && (payload as { status?: unknown } | null)?.status === "queued") setRefreshQueued(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key, scope]);

  if (sales === null) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4" aria-label="Loading graded sales">
        <p className="text-sm text-[#b3a694]">Checking recorded sales…</p>
      </section>
    );
  }
  return <ListingSalesView scope={scope} summary={summary} sales={sales} priceCents={null} ebayHref={ebayHref ?? null} refreshQueued={refreshQueued} />;
}
