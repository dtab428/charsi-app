import assert from "node:assert/strict";
import { test } from "node:test";
import { FOOTER_SECTIONS, HEADER_PILL_LINKS, MENU_LINKS, MENU_SECTIONS, NAV_GROUPS, NAV_LINKS } from "./nav";

// Site map (§38.3): every page has a decided placement, and the header
// menu + footer together reach everything — nothing exists without a path.

test("nav lists every page on the site", () => {
  const hrefs = NAV_LINKS.map((link) => link.href);
  for (const href of [
    "/",
    "/listings",
    "/servers",
    "/servers/digests",
    "/fake-watch",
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

// The Desk lives at "/" for everyone (Dec 25, Dan: no sign-in wall
// at the door) — there is deliberately no /desk route, so /desk 404s.
// The site-map link points at "/" and its blurb says so outright, so
// a signed-out visitor who taps it opens the Desk directly instead of
// landing back on the landing page and wondering if the link is broken.

test("the Desk link points at home and says the Desk lives there", () => {
  const desk = NAV_LINKS.find((link) => link.label === "Desk");
  assert.ok(desk, "site map has a Desk link");
  assert.equal(desk.href, "/", "the Desk lives at /, not at a /desk route");
  assert.ok(desk.blurb?.includes("home page"), "the blurb says the Desk lives on the home page");
  assert.ok(desk.blurb?.includes("no sign-in"), "the blurb says no sign-in is needed to try it");
  assert.ok(!NAV_LINKS.some((link) => link.href === "/desk" || link.href.startsWith("/desk/")), "no nav link points at a /desk route that does not exist");
});

// Nav grouping (Dan, Dec 24): fifteen links in one flat list is hard on
// the eyes, so every link belongs to exactly one of three groups and
// carries a small SVG icon — the menu and the footer share the grouping,
// and nothing drops out of reach by being grouped.

test("every link belongs to one of the three nav groups", () => {
  for (const link of NAV_LINKS) {
    assert.ok(NAV_GROUPS.includes(link.group), `${link.href} has no nav group`);
  }
});

test("every link carries an icon", () => {
  for (const link of NAV_LINKS) {
    // Lucide icons are components: a function or a forwardRef object.
    assert.ok(link.icon != null, `${link.href} has no icon`);
    assert.ok(typeof link.icon === "function" || typeof link.icon === "object", `${link.href} icon is not a component`);
  }
});

test("menu sections cover every link exactly once, grouped", () => {
  const sectionHrefs = MENU_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  assert.equal(new Set(sectionHrefs).size, sectionHrefs.length, "a link appears in two menu sections");
  for (const link of NAV_LINKS) assert.ok(sectionHrefs.includes(link.href), `menu sections missing: ${link.href}`);
  for (const section of MENU_SECTIONS) {
    assert.ok(NAV_GROUPS.includes(section.heading), `unknown menu section: ${section.heading}`);
    for (const link of section.links) assert.equal(link.group, section.heading, `${link.href} sits under the wrong heading`);
  }
});

test("footer sections are the same groups as the menu", () => {
  assert.deepEqual(
    FOOTER_SECTIONS.map((section) => section.heading),
    MENU_SECTIONS.map((section) => section.heading),
  );
  const footerHrefs = FOOTER_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  const menuHrefs = MENU_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  assert.deepEqual([...footerHrefs].sort(), [...menuHrefs].sort());
});
