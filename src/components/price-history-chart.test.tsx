import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { chartTime, PriceHistoryChartClient, type PriceHistorySeries } from "./price-history-chart-client";

// Stage 2 chart: per-grade selector, a daily median line, and one dot
// per individual sale. Static markup only covers the initial (Raw)
// selection — the buttons and their aria-pressed state are what the
// server-rendered page carries; the click switching is client-side.

const series: PriceHistorySeries[] = [
  {
    scope: "raw",
    label: "Raw",
    medians: [
      { day: "2026-12-01", value: 300 },
      { day: "2026-12-02", value: 310 },
    ],
    sales: [{ day: "2026-12-01T12:00:00Z", value: 295 }],
  },
  {
    scope: "PSA-8",
    label: "PSA 8",
    medians: [{ day: "2026-12-02", value: 1200 }],
    sales: [
      { day: "2026-12-01T12:00:00Z", value: 1150 },
      { day: "2026-12-02T12:00:00Z", value: 1250 },
    ],
  },
];

test("chart times parse YYYY-MM-DD days and ISO timestamps, and pass garbage through", () => {
  assert.equal(chartTime("2026-12-02"), Date.parse("2026-12-02T00:00:00Z"));
  assert.equal(chartTime("2026-12-01T12:00:00Z"), Date.parse("2026-12-01T12:00:00Z"));
  assert.equal(chartTime("not-a-date"), null);
});

test("the chart shows a grade selector and draws the Raw median line plus its sale dots", () => {
  const markup = renderToStaticMarkup(<PriceHistoryChartClient series={series} />);
  assert.ok(markup.includes("Raw"), "Raw button is rendered");
  assert.ok(markup.includes("PSA 8"), "PSA 8 button is rendered");
  assert.ok(markup.includes('aria-pressed="true"'), "the selected grade is marked");
  // Raw series: 2 median circles + 1 sale dot. PSA 8 is not the active
  // series, so its points are not drawn.
  assert.equal(markup.match(/<circle/g)?.length, 3);
  assert.ok(markup.includes("Sold price history for Raw: 2 daily medians and 1 individual sale"), "aria label states the active series");
  assert.ok(markup.includes("Dots are individual sales"), "the dots are explained");
});

test("a single series has no grade selector", () => {
  const markup = renderToStaticMarkup(<PriceHistoryChartClient series={[series[0]]} />);
  assert.ok(!markup.includes('role="group"'), "no selector for one grade");
  assert.ok(markup.includes("Sold price history for Raw"), "the chart still renders");
});

test("an empty series list renders nothing", () => {
  assert.equal(renderToStaticMarkup(<PriceHistoryChartClient series={[]} />), "");
});

test("slice 18: the active series shows its one-line sales summary, and multi-source attribution follows", () => {
  const withSummary: PriceHistorySeries[] = [
    {
      ...series[0],
      summary: "Median $300 · 3 sales (eBay 2, Goldin 1) · Thin market — few recent sales",
      multiSource: true,
    },
  ];
  const markup = renderToStaticMarkup(<PriceHistoryChartClient series={withSummary} />);
  assert.ok(markup.includes("Median $300 · 3 sales (eBay 2, Goldin 1)"), "the summary line renders");
  assert.ok(markup.includes("including Goldin, Fanatics, Heritage, and Charsi sales where stored"), "multi-source attribution shows");
});

test("slice 18: no summary means no summary line and plain eBay attribution", () => {
  const markup = renderToStaticMarkup(<PriceHistoryChartClient series={series} />);
  assert.ok(!markup.includes("Median $"), "no summary line without a summary");
  assert.ok(markup.includes("Sold data by SoldComps.io."), "plain attribution");
  assert.ok(!markup.includes("including Goldin"), "no multi-source line without house rows");
});
