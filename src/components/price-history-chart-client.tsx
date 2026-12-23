"use client";

import { useId, useMemo, useState } from "react";

/**
 * Per-grade price history for one print: a daily median line plus one
 * dot per individual sale, on a shared time axis. The server wrapper
 * (price-history-chart.tsx) loads every grade scope with stored data;
 * this client only switches between them — no fetching, no SoldComps.
 * Visual language matches PriceChart (same palette, sizes, hover
 * readout) so the two charts sit together on the card page.
 */

export type HistoryMedianPoint = { day: string; value: number };
export type HistorySalePoint = { day: string; value: number };

export type PriceHistorySeries = {
  scope: string;
  label: string;
  medians: HistoryMedianPoint[];
  /** Sales with a known sold date only — a dateless sale has no x. */
  sales: HistorySalePoint[];
  /** Slice 18: one digestible line — median, sale count with sources, trend, thin-market flag — or null when there is nothing to summarize. */
  summary?: string | null;
  /** Slice 18: true when any stored sale for this scope came from Goldin / Fanatics / Heritage / Charsi, not eBay. */
  multiSource?: boolean;
};

function fmt(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: value >= 200 ? 0 : 2 }).format(value);
  } catch {
    return String(value);
  }
}

/** Pure: "2026-12-02" or an ISO timestamp -> epoch ms, or null when unparseable. */
export function chartTime(value: string): number | null {
  const parsed = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isFinite(parsed) ? parsed : null;
}

type HoverPoint = { time: number; value: number; label: string; kind: "median" | "sale" };

export function PriceHistoryChartClient({ series }: { series: PriceHistorySeries[] }) {
  const gradient = useId();
  const [selected, setSelected] = useState(() => {
    const raw = series.findIndex((entry) => entry.scope === "raw");
    return raw >= 0 ? raw : 0;
  });
  const [hover, setHover] = useState<number | null>(null);
  // Hooks below must run unconditionally, so an empty series list uses a
  // fallback for the hook calls and returns null only after them.
  const emptySeries: PriceHistorySeries = { scope: "raw", label: "Raw", medians: [], sales: [] };
  const active = series[Math.min(selected, series.length - 1)] ?? series[0] ?? emptySeries;

  const width = 640;
  const height = 190;
  const pad = { left: 8, right: 8, top: 16, bottom: 22 };

  const points = useMemo<HoverPoint[]>(() => {
    const all: HoverPoint[] = [];
    for (const median of active.medians) {
      const time = chartTime(median.day);
      if (time == null) continue;
      all.push({ time, value: median.value, label: median.day, kind: "median" });
    }
    for (const sale of active.sales) {
      const time = chartTime(sale.day);
      if (time == null) continue;
      all.push({ time, value: sale.value, label: sale.day.slice(0, 10), kind: "sale" });
    }
    return all.sort((a, b) => a.time - b.time);
  }, [active]);

  const medians = useMemo(
    () =>
      active.medians
        .map((median) => ({ time: chartTime(median.day), value: median.value, day: median.day }))
        .filter((median): median is { time: number; value: number; day: string } => median.time != null)
        .sort((a, b) => a.time - b.time),
    [active],
  );
  const sales = useMemo(
    () =>
      active.sales
        .map((sale) => ({ time: chartTime(sale.day), value: sale.value, day: sale.day }))
        .filter((sale): sale is { time: number; value: number; day: string } => sale.time != null)
        .sort((a, b) => a.time - b.time),
    [active],
  );

  const values = points.map((point) => point.value);
  const low = values.length > 0 ? Math.min(...values) : 0;
  const high = values.length > 0 ? Math.max(...values) : 1;
  const span = high - low || Math.max(high * 0.1, 1);
  const min = low - span * 0.15;
  const max = high + span * 0.15;
  const times = points.map((point) => point.time);
  const tMin = times.length > 0 ? Math.min(...times) : 0;
  const tMax = times.length > 0 ? Math.max(...times) : 1;
  const tSpan = tMax - tMin || 86_400_000;
  const x = (time: number) => (tMax === tMin ? width / 2 : pad.left + ((time - tMin) / tSpan) * (width - pad.left - pad.right));
  const y = (value: number) => pad.top + (1 - (value - min) / (max - min)) * (height - pad.top - pad.bottom);
  const line = medians.map((median, index) => `${index === 0 ? "M" : "L"}${x(median.time).toFixed(1)},${y(median.value).toFixed(1)}`).join(" ");
  const area = medians.length > 1 ? `${line} L${x(medians[medians.length - 1].time).toFixed(1)},${height - pad.bottom} L${x(medians[0].time).toFixed(1)},${height - pad.bottom} Z` : "";
  const hovered = hover == null ? null : points[hover] ?? null;
  const latest = points.length > 0 ? points[points.length - 1] : null;
  const readout = hovered ?? latest;
  const firstLabel = points.length > 0 ? points[0].label.slice(0, 10) : "";
  const lastLabel = points.length > 0 ? points[points.length - 1].label.slice(0, 10) : "";

  if (series.length === 0) return null;

  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sold price history</h3>
        {readout ? (
          <p className="text-right">
            <span className="font-serif text-2xl text-[#f3ecdf]">{fmt(readout.value, "USD")}</span>
            <span className="ml-2 text-xs text-[#b3a694]">
              {readout.label.slice(0, 10)}
              {readout.kind === "sale" ? " · sale" : " · median"}
            </span>
          </p>
        ) : null}
      </div>
      {series.length > 1 ? (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Grade">
          {series.map((entry, index) => (
            <button
              key={entry.scope}
              type="button"
              onClick={() => {
                setSelected(index);
                setHover(null);
              }}
              aria-pressed={index === selected}
              className={
                index === selected
                  ? "rounded-full border border-[#d4a574] bg-[#d4a574]/15 px-3 py-1 text-xs font-medium text-[#ecd0ab]"
                  : "rounded-full border border-white/15 px-3 py-1 text-xs text-[#b3a694] hover:border-white/30 hover:text-[#f3ecdf]"
              }
            >
              {entry.label}
            </button>
          ))}
        </div>
      ) : null}
      {active.summary ? <p className="mt-3 text-sm leading-relaxed text-[#f3ecdf]">{active.summary}</p> : null}
      {points.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-white/15 px-3 py-6 text-center text-sm text-[#b3a694]">No sold price history yet.</p>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="mt-3 h-auto w-full touch-none"
          role="img"
          aria-label={`Sold price history for ${active.label}: ${medians.length} daily median${medians.length === 1 ? "" : "s"} and ${sales.length} individual sale${sales.length === 1 ? "" : "s"}, from ${fmt(low, "USD")} to ${fmt(high, "USD")}`}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientX - box.left) / box.width;
            const time = tMin + ratio * tSpan;
            let nearest = 0;
            let best = Number.POSITIVE_INFINITY;
            points.forEach((point, index) => {
              const distance = Math.abs(point.time - time);
              if (distance < best) {
                best = distance;
                nearest = index;
              }
            });
            setHover(nearest);
          }}
        >
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#d4a574" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#d4a574" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((fraction) => (
            <line key={fraction} x1={pad.left} x2={width - pad.right} y1={pad.top + fraction * (height - pad.top - pad.bottom)} y2={pad.top + fraction * (height - pad.top - pad.bottom)} stroke="white" strokeOpacity="0.06" />
          ))}
          {area ? <path d={area} fill={`url(#${gradient})`} /> : null}
          {medians.length > 1 ? <path d={line} fill="none" stroke="#d4a574" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" /> : null}
          {medians.map((median) => (
            <circle key={`median-${median.day}`} cx={x(median.time)} cy={y(median.value)} r={hovered?.kind === "median" && hovered.label === median.day ? 5.5 : 4} fill="#14110e" stroke="#d4a574" strokeWidth="2" />
          ))}
          {sales.map((sale, index) => (
            <circle key={`sale-${sale.day}-${index}`} cx={x(sale.time)} cy={y(sale.value)} r={hovered?.kind === "sale" && hovered.label === sale.day.slice(0, 10) ? 5.5 : 3.5} fill="#d4a574" stroke="#14110e" strokeWidth="1.5">
              <title>
                {fmt(sale.value, "USD")} · {sale.day.slice(0, 10)}
              </title>
            </circle>
          ))}
          {hovered ? <line x1={x(hovered.time)} x2={x(hovered.time)} y1={pad.top} y2={height - pad.bottom} stroke="#d4a574" strokeOpacity="0.4" /> : null}
          <text x={pad.left} y={height - 5} fontSize="11" fill="#b3a694">
            {firstLabel}
          </text>
          {points.length > 1 ? (
            <text x={width - pad.right} y={height - 5} fontSize="11" fill="#b3a694" textAnchor="end">
              {lastLabel}
            </text>
          ) : null}
        </svg>
      )}
      <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">
        Median eBay sold price per day, saved while this print is favorited. Dots are individual sales
        {active.multiSource ? " — including Goldin, Fanatics, Heritage, and Charsi sales where stored" : ""}. Sold data by SoldComps.io
        {active.multiSource ? " + the auction houses" : ""}.
      </p>
    </section>
  );
}
