import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FOOTER_SECTIONS, HEADER_PILL_LINKS, MENU_LINKS, MENU_SECTIONS, NAV_GROUPS, NAV_LINKS } from "./nav";

// Site map (§38.3): every page has a decided placement, and the header
// menu + footer together reach everything — nothing exists without a path.

test("nav lists every page on the site", () => {
  const hrefs = NAV_LINKS.map((link) => link.href);
  for (const href of [
    "/",
    "/listings",
    "/sealed",
    "/servers",
    "/servers/digests",
    "/fake-watch",
    "/servers/join",
    "/trades",
    "/claims",
    "/developers",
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

test("mobile menu reaches every menu-placed link — footer-only links stay out", () => {
  const menuHrefs = MENU_LINKS.map((link) => link.href);
  for (const link of NAV_LINKS.filter((candidate) => candidate.placement.includes("menu"))) {
    assert.ok(menuHrefs.includes(link.href), `menu missing: ${link.href}`);
  }
  for (const link of NAV_LINKS.filter((candidate) => !candidate.placement.includes("menu"))) {
    assert.ok(!menuHrefs.includes(link.href), `menu must not carry footer-only: ${link.href}`);
  }
  assert.equal(MENU_LINKS.length, NAV_LINKS.filter((link) => link.placement.includes("menu")).length);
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

test("the cart is in the site map — menu and footer reach /cart", () => {
  const cart = NAV_LINKS.find((link) => link.href === "/cart");
  assert.ok(cart, "site map has a Cart link");
  assert.ok(cart.placement.includes("menu"), "cart must be in the mobile menu");
  assert.ok(cart.placement.includes("footer"), "cart must be in the footer");
  assert.ok(!cart.placement.includes("header"), "the cart is a header icon, not a pill");
});

test("the Desk link points at home and says the Desk lives there", () => {
  const desk = NAV_LINKS.find((link) => link.label === "Desk");
  assert.ok(desk, "site map has a Desk link");
  assert.equal(desk.href, "/", "the Desk lives at /, not at a /desk route");
  // IA slice 4: the blurb is one short line; the "lives on the home
  // page" detail moved to the tooltip — the two together still say it.
  const deskCopy = `${desk.blurb ?? ""} ${desk.tooltip ?? ""}`;
  assert.ok(deskCopy.includes("home page"), "the Desk copy says the Desk lives on the home page");
  assert.ok(deskCopy.includes("no sign-in"), "the Desk copy says no sign-in is needed to try it");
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

test("menu sections cover every menu link exactly once, grouped", () => {
  const sectionHrefs = MENU_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  assert.equal(new Set(sectionHrefs).size, sectionHrefs.length, "a link appears in two menu sections");
  for (const link of MENU_LINKS) assert.ok(sectionHrefs.includes(link.href), `menu sections missing: ${link.href}`);
  for (const section of MENU_SECTIONS) {
    assert.ok(NAV_GROUPS.includes(section.heading), `unknown menu section: ${section.heading}`);
    for (const link of section.links) assert.equal(link.group, section.heading, `${link.href} sits under the wrong heading`);
  }
});

test("footer sections are the same groups as the menu, plus the footer-only links", () => {
  assert.deepEqual(
    FOOTER_SECTIONS.map((section) => section.heading),
    MENU_SECTIONS.map((section) => section.heading),
  );
  const footerHrefs = FOOTER_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  const menuHrefs = MENU_SECTIONS.flatMap((section) => section.links.map((link) => link.href));
  for (const href of menuHrefs) assert.ok(footerHrefs.includes(href), `footer missing a menu link: ${href}`);
  for (const link of NAV_LINKS) assert.ok(footerHrefs.includes(link.href), `footer missing: ${link.href}`);
  // The footer is the full site map: it carries every link, including
  // the footer-only ones the menu leaves out.
  assert.equal(new Set(footerHrefs).size, NAV_LINKS.length);
});

// IA slice 4 (Dec 25) — nav + footer: Sealed + Developers + Claim
// queue get homes, Trades moves group, footer blurbs go to one line.

test("sealed products get their own Marketplace link (P4)", () => {
  const sealed = NAV_LINKS.find((link) => link.href === "/sealed");
  assert.ok(sealed, "site map has a Sealed products link");
  assert.equal(sealed.label, "Sealed products");
  assert.equal(sealed.group, "Marketplace", "sealed is a browse surface, it belongs with browsing");
  assert.ok(sealed.placement.includes("menu"), "sealed must be in the menu (and the desktop dropdowns, which share its sections)");
  assert.ok(sealed.placement.includes("footer"), "sealed must be in the footer");
  assert.ok(!sealed.placement.includes("header"), "sealed is not a header pill — the pill row is full by design");
});

test("claim queue lives in Your account, in the menu and the footer (P4)", () => {
  const claims = NAV_LINKS.find((link) => link.href === "/claims");
  assert.ok(claims, "site map has a Claim queue link");
  assert.equal(claims.label, "Claim queue");
  assert.equal(claims.group, "Your account", "sellers look for the queue near their own stuff");
  assert.ok(claims.placement.includes("menu"), "claim queue must be in the menu");
  assert.ok(claims.placement.includes("footer"), "claim queue must be in the footer");
});

test("developers is footer-only, in Support & info, plus Seller Dashboard (P4)", () => {
  const devs = NAV_LINKS.find((link) => link.href === "/developers");
  assert.ok(devs, "site map has a Developers link");
  assert.equal(devs.group, "Support & info");
  assert.deepEqual(devs.placement, ["footer"], "developers is footer-only — most users never need it, so it stays out of the header and the menu");
  const sellerSource = readFileSync(new URL("../app/account/seller/page.tsx", import.meta.url), "utf8");
  assert.ok(sellerSource.includes('href="/developers"'), "Seller Dashboard must link to Developers");
});

test("trades moved from Marketplace to Your account (P10)", () => {
  const trades = NAV_LINKS.find((link) => link.href === "/trades");
  assert.ok(trades, "site map still has a Trades link");
  assert.equal(trades.group, "Your account", "trades is listing creation, not browsing");
  assert.equal(trades.href, "/trades", "the URL did not change, so no redirect is needed — the link itself moved groups");
  assert.ok(!MENU_SECTIONS.find((section) => section.heading === "Marketplace")?.links.some((link) => link.href === "/trades"), "no Trades entry may remain under Marketplace");
  assert.ok(MENU_SECTIONS.find((section) => section.heading === "Your account")?.links.some((link) => link.href === "/trades"), "Trades must sit under Your account in the menu");
  assert.ok(FOOTER_SECTIONS.find((section) => section.heading === "Your account")?.links.some((link) => link.href === "/trades"), "Trades must sit under Your account in the footer");
});

test("add your server keeps its nav entry", () => {
  const add = NAV_LINKS.find((link) => link.href === "/servers/join");
  assert.ok(add, "Add your server must still be in the nav");
  assert.equal(add.label, "Add your server");
  assert.ok(add.placement.includes("menu"), "Add your server must stay in the menu");
  assert.ok(add.placement.includes("footer"), "Add your server must stay in the footer");
});

test("footer blurbs are one short line; longer detail is a tooltip, not visible text", () => {
  for (const link of NAV_LINKS) {
    if (!link.blurb) continue;
    assert.ok(link.blurb.length <= 60, `${link.href} blurb is ${link.blurb.length} chars — trim it to one short line and move the rest to a tooltip`);
  }
  // The five blurbs trimmed in this slice still carry their detail.
  for (const href of ["/", "/servers", "/servers/my", "/servers/join", "/account/seller"]) {
    const link = NAV_LINKS.find((candidate) => candidate.href === href);
    assert.ok(link?.tooltip && link.tooltip.length > 0, `${href} must keep its trimmed detail as a tooltip`);
  }
});
