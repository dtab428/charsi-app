import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  GIVEAWAY_STATUS_TONES,
  LISTING_STATUS_TONES,
  ListRow,
  ListRowAside,
  ListRowBody,
  ListRowMeta,
  ListRowMetaText,
  ListRowPrice,
  ListRowTile,
  ListRowTitle,
  ListRows,
  OFFER_STATUS_TONES,
  ORDER_STATUS_TONES,
  StatusPill,
} from "./list-row";

// Dec 25, 2026 — Dan's My Listings screenshot at 390px: the row was a
// loose text blob ("Umbreon · Holofoil $55.00 · active") with "active"
// wrapping onto its own line. The shared row fixes it structurally:
// the status is a non-wrapping pill, the title truncates, the middle
// takes the leftover width (min-w-0), and the price/actions sit in a
// fixed right-hand slot. These tests assert the classes that make that
// true, because a 390px layout failure is a class failure.

test("StatusPill never wraps: whitespace-nowrap and shrink-0", () => {
  const html = renderToStaticMarkup(<StatusPill label="active" tone="gold" />);
  assert.match(html, /whitespace-nowrap/);
  assert.match(html, /shrink-0/);
  assert.match(html, /rounded-full/);
  assert.match(html, />active</);
});

test("StatusPill tones carry the right colors", () => {
  assert.match(renderToStaticMarkup(<StatusPill label="active" tone="gold" />), /bg-\[#d4a574\]\/25/);
  assert.match(renderToStaticMarkup(<StatusPill label="x" tone="danger" />), /text-red-200/);
  assert.match(renderToStaticMarkup(<StatusPill label="x" tone="muted" />), /text-\[#b3a694\]/);
  assert.match(renderToStaticMarkup(<StatusPill label="Sample" tone="outline" />), /border-dashed/);
});

test("status tone maps cover every status value", () => {
  assert.equal(LISTING_STATUS_TONES.active, "gold");
  assert.equal(LISTING_STATUS_TONES.reserved, "neutral");
  assert.equal(LISTING_STATUS_TONES.sold, "neutral");
  assert.equal(LISTING_STATUS_TONES.cancelled, "muted");
  assert.equal(LISTING_STATUS_TONES.draft, "muted");
  assert.equal(LISTING_STATUS_TONES.ended, "muted");
  assert.equal(OFFER_STATUS_TONES.open, "gold");
  assert.equal(OFFER_STATUS_TONES.accepted, "neutral");
  assert.equal(OFFER_STATUS_TONES.declined, "muted");
  assert.equal(OFFER_STATUS_TONES.withdrawn, "muted");
  assert.equal(ORDER_STATUS_TONES.delivered, "gold");
  assert.equal(ORDER_STATUS_TONES.shipped, "neutral");
  assert.equal(ORDER_STATUS_TONES.paid, "neutral");
  assert.equal(ORDER_STATUS_TONES.unpaid, "neutral");
  assert.equal(ORDER_STATUS_TONES.refunded, "muted");
  assert.equal(ORDER_STATUS_TONES.cancelled, "muted");
  assert.equal(ORDER_STATUS_TONES.disputed, "danger");
  assert.equal(GIVEAWAY_STATUS_TONES.open, "gold");
  assert.equal(GIVEAWAY_STATUS_TONES.drawn, "muted");
});

test("a full row renders thumb, truncating title, pill meta, and a right-hand price", () => {
  const html = renderToStaticMarkup(
    <ListRows>
      <ListRow>
        <span className="w-16 shrink-0 sm:w-20">thumb</span>
        <ListRowBody>
          <ListRowTitle>Umbreon · Holofoil</ListRowTitle>
          <ListRowMeta>
            <StatusPill label="active" tone="gold" />
            <ListRowMetaText>review to publish</ListRowMetaText>
          </ListRowMeta>
        </ListRowBody>
        <ListRowAside>
          <ListRowPrice>$55.00</ListRowPrice>
        </ListRowAside>
      </ListRow>
    </ListRows>,
  );
  // One bounded row, not a gap-separated blob.
  assert.match(html, /divide-y divide-white\/10/);
  // Title truncates instead of pushing the price off-screen.
  assert.match(html, /block truncate font-medium/);
  // Middle takes leftover width; aside never shrinks.
  assert.match(html, /min-w-0 flex-1/);
  assert.match(html, /flex shrink-0 flex-col items-end/);
  assert.match(html, /\$55\.00/);
  assert.match(html, />active</);
});

test("ListRowTile is a fixed-width slot like a thumbnail", () => {
  const html = renderToStaticMarkup(<ListRowTile label="Plan" />);
  assert.match(html, /w-11 shrink-0/);
  assert.match(html, />Plan</);
});

test("every list view renders on the shared row — no loose inline-status text left", () => {
  // The four pages/components that had the loose shape now import the
  // shared row, and none of them renders a status as bare inline text.
  const pages = [
    "src/app/account/listings/page.tsx",
    "src/app/account/orders/page.tsx",
    "src/app/account/seller/page.tsx",
    "src/components/listing-detail.tsx",
  ];
  for (const page of pages) {
    const source = readFileSync(new URL(`../../${page}`, import.meta.url), "utf8");
    assert.ok(source.includes("@/components/list-row"), `${page} must use the shared list row`);
  }
  const listings = readFileSync(new URL("../../src/app/account/listings/page.tsx", import.meta.url), "utf8");
  assert.ok(!listings.includes("· {listing.status}"), "My Listings must not render status as inline text");
  assert.ok(!listings.includes("· {offer.status}"), "My Offers must not render status as inline text");
  const seller = readFileSync(new URL("../../src/app/account/seller/page.tsx", import.meta.url), "utf8");
  assert.ok(!seller.includes("· {order.status}"), "seller recent sales must not render status as inline text");
  const detail = readFileSync(new URL("../../src/components/listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(!detail.includes("· {offer.status}"), "listing offer rows must not render status as inline text");
});

test("Order History has no sample code path in the UI (Dec 25 sample rule)", () => {
  const orders = readFileSync(new URL("../../src/app/account/orders/page.tsx", import.meta.url), "utf8");
  assert.ok(!orders.includes("SamplePill"), "no SAMPLE badge on order rows");
  assert.ok(!orders.includes("SEED_ORDERS"), "no built-in sample section");
  assert.ok(!orders.includes("sampleCount"), "no sample counting in the UI");
  assert.ok(!orders.includes("Sample data on your account"), "no sample explainer strip in the UI");
  // PR #129 keeps one quiet "Clear demo orders" link at the bottom (the
  // way demo data is cleared) — that link is allowed; a badge, a strip,
  // or any sample wording on the rows themselves is not.
  assert.ok(orders.includes("Clear demo orders"), "the quiet clear link stays");
  const details = readFileSync(new URL("../../src/components/order-details.tsx", import.meta.url), "utf8");
  assert.ok(!details.includes("Sample order"), "no sample banner on order details");
  assert.ok(!details.includes("sample order."), "no sample wording in 'Not recorded'");
});
