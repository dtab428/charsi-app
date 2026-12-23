import assert from "node:assert/strict";
import { test } from "node:test";
import { FOOTER_SECTIONS, HEADER_PILL_LINKS, MENU_LINKS, NAV_LINKS } from "./nav";

// Site map (§38.3): every page has a decided placement, and the header
// menu + footer together reach everything — nothing exists without a path.

test("nav lists every page on the site", () => {
  const hrefs = NAV_LINKS.map((link) => link.href);
  for (const href of [
    "/",
    "/listings",
    "/servers",
    "/servers/digests",
    "/servers/join",
    "/trades",
    "/collection",
    "/wishlist",
    "/account/listings",
    "/account/orders",
    "/account/seller",
    "/account",
    "/support/tickets",
    "/about",
  ]) {
    assert.ok(hrefs.includes(href), `site map missing: ${href}`);
  }
});

test("nav has no duplicate hrefs", () => {
  const hrefs = NAV_LINKS.map((link) => link.href);
  assert.equal(new Set(hrefs).size, hrefs.length);
});

test("seller dashboard gets a header link, visible to everyone", () => {
  const seller = NAV_LINKS.find((link) => link.href === "/account/seller");
  assert.ok(seller);
  assert.ok(seller.placement.includes("header"), "seller dashboard must be in the header");
});

test("mobile menu reaches every link — nothing drops out of reach", () => {
  assert.equal(MENU_LINKS.length, NAV_LINKS.length);
  for (const link of NAV_LINKS) assert.ok(MENU_LINKS.includes(link));
});

test("footer sections cover the whole site map", () => {
  const footerHrefs = FOOTER_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  for (const link of NAV_LINKS) assert.ok(footerHrefs.includes(link.href), `footer missing: ${link.href}`);
});

test("header pills stay short — the full list lives in the menu and footer", () => {
  assert.ok(HEADER_PILL_LINKS.length < NAV_LINKS.length);
  assert.ok(HEADER_PILL_LINKS.every((link) => MENU_LINKS.includes(link)));
});

test("all-servers feed is the marketplace, not a second feed", () => {
  const feed = NAV_LINKS.find((link) => link.href === "/listings");
  assert.ok(feed);
  assert.equal(feed.label, "Marketplace");
});
