import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Dual display (Dan, Dec 25): every price on the listing page shows
// USD first with the preferred-currency equivalent in parentheses —
// the detail page is a big client component, so this is a source
// check: no price may render through the USD-only money() formatter.
test("listing detail renders every price through the dual display", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("useCurrency"), "detail page must read the currency preference");
  assert.ok(source.includes("const { dual } = useCurrency()"), "detail page must use dual()");
  assert.ok(!source.includes("money("), "no price may render through the USD-only money() formatter");
  const sites = source.match(/dual\(/g) ?? [];
  // Dec 25: the market line lives in its own component
  // (market-price-line.tsx) and renders the aggregate + range through
  // dual() there — count both files, still 16 price renders total.
  const marketLine = readFileSync(new URL("./market-price-line.tsx", import.meta.url), "utf8");
  assert.ok(marketLine.includes("useCurrency"), "market line must read the currency preference");
  assert.ok(!marketLine.includes("money("), "market line must not use the USD-only money() formatter");
  const marketSites = marketLine.match(/dual\(/g) ?? [];
  assert.equal(
    sites.length + marketSites.length,
    16,
    "all 16 price renders must use dual(): main price, starting bid, bid rows, won/ended banners, market line aggregate + range, drop prices, offer rows, minimum bid",
  );
});

test("listing detail main price keeps Best Offer for a priceless listing", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(
    source.includes('displayBidCents == null ? "Best Offer" : dual(displayBidCents / 100, "USD")'),
    "priceless listing must stay Best Offer, never $0 or a bare conversion",
  );
});

// Discord-import provenance (Dan, Dec 25): a listing pulled from
// Discord carries a small "Imported from Discord" chip on the listing
// page, linking to the original message, with the channel, server,
// and posted time in a tooltip. The chip renders only for Discord
// listings — never for site-created ones — and never shows a raw
// channel or guild id.
test("listing detail flags Discord-imported listings with a provenance chip", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('listing.source === "discord"'), "chip renders only for Discord listings");
  assert.ok(source.includes("Imported from Discord"), "chip names the import source");
  assert.ok(source.includes("href={discordProvenance.messageUrl}"), "chip links to the original message");
  assert.ok(source.includes('target="_blank"'), "message link opens in a new tab");
  assert.ok(source.includes('rel="noreferrer"'), "message link carries noreferrer");
  assert.ok(source.includes("discordProvenanceTooltipText(discordProvenance)"), "tooltip carries the channel/server/posted time");
  assert.ok(source.includes("DISCORD_PROVENANCE_UNRESOLVED_TOOLTIP"), "unresolved imports get the honest fallback tooltip");
  assert.ok(!source.includes("discordProvenance.guildId"), "chip never renders a raw guild id");
  assert.ok(!source.includes("discordProvenance.channelId"), "chip never renders a raw channel id");
  const page = readFileSync(new URL("../app/listings/[id]/page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes("discordProvenance={discordProvenance}"), "listing page passes the provenance prop");
  assert.ok(page.includes("getDiscordProvenance"), "listing page resolves the provenance server-side");
});
// listing page — the buyer just sees the price. Fee language lives only
// where seller fees are relevant (checkout, listing creation, seller
// views, pricing page). The account-page seller verification form keeps
// its own copy; the listing detail must not render one at all.
test("listing detail carries no fee blurb", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(!source.includes("feeFraming"), "no fee-framing prop on the listing detail");
  assert.ok(!source.includes("About 5% total"), "no fee framing copy on the listing page");
  assert.ok(!source.includes("Stripe processing"), "no Stripe fee copy on the listing page");
  const page = readFileSync(new URL("../app/listings/[id]/page.tsx", import.meta.url), "utf8");
  assert.ok(!page.includes("feeFraming"), "listing page must not pass a fee framing to the detail");
  assert.ok(!page.includes("feeFramingLine"), "listing page must not import the fee framing line");
});
