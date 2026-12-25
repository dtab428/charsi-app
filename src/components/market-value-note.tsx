"use client";

import { useEffect, useState } from "react";
import { money } from "@/lib/format";
import { dealBand, dealBandLabel, pctOfMarket } from "@/lib/market-value";
import type { MarketValueItem } from "@/app/api/market-value/route";

/**
 * % of market value on a live price (slice 18C, §34.7): "Under value ·
 * 80% of market value · market $1,000". The market figure sits beside
 * the % so the number is checkable, and the band word says at a glance
 * whether the listing is under, at, or over value. Renders nothing
 * when there is no estimate — the % hides with it.
 */

/** Presentational: the % line for one live price against its comp estimate. Null when either side is missing. */
export function MarketValueNote({ priceCents, marketCents }: { priceCents: number | null | undefined; marketCents: number | null | undefined }) {
  const pct = pctOfMarket(priceCents, marketCents);
  const band = dealBand(pct);
  const bandLabel = dealBandLabel(band);
  if (pct == null || bandLabel == null || marketCents == null) return null;
  const tone = band === "under" ? "text-[#bfe3b8]" : band === "over" ? "text-[#e8a0a0]" : "text-[#b3a694]";
  return (
    <p className={`text-xs ${tone}`}>
      {bandLabel} · {pct}% of market value · market {money(marketCents / 100, "USD")}
    </p>
  );
}

export type MarketValueKey = { printKey: string; scope: string };

/** Shared empty answer for "no pairs to value" — stable across renders so callers memoizing on it do not churn. */
const EMPTY_MAP = new Map<string, number | null>();

/**
 * One batched fetch for a set of (print, grade scope) pairs: the
 * comp estimate per pair, keyed `${printKey}::${scope}`. Null while
 * loading; a map afterwards, even when every estimate is missing —
 * a missing estimate is an answer (render nothing), not a retry.
 * Callers dedupe their pairs first; the route caps at 50 per call.
 */
export function useMarketValues(items: MarketValueKey[]): Map<string, number | null> | null {
  const [values, setValues] = useState<Map<string, number | null> | null>(null);
  const key = items
    .map((item) => `${item.printKey}::${item.scope}`)
    .filter((entry, index, all) => all.indexOf(entry) === index)
    .sort()
    .join("|");
  useEffect(() => {
    if (!key) return;
    let live = true;
    const pairs = key.split("|").map((entry) => {
      const sep = entry.lastIndexOf("::");
      return { printKey: entry.slice(0, sep), scope: entry.slice(sep + 2) };
    });
    fetch("/api/market-value", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: pairs }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { values?: MarketValueItem[] } | null) => {
        if (!live) return;
        const next = new Map<string, number | null>();
        for (const value of payload?.values ?? []) next.set(`${value.printKey}::${value.scope}`, value.medianCents);
        setValues(next);
      })
      .catch(() => {
        if (live) setValues(new Map());
      });
    return () => {
      live = false;
    };
  }, [key]);
  // No pairs, no fetch: the empty map means "nothing to show".
  if (!key) return EMPTY_MAP;
  return values;
}

/** The map key for one listing's (print, grade scope) pair. */
export function marketValueKey(printKey: string, scope: string): string {
  return `${printKey}::${scope}`;
}
