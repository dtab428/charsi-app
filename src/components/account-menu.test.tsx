import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteHeader } from "./account-menu";
import { CurrencyProvider } from "./currency";
import { HEADER_PILL_LINKS, MENU_LINKS } from "../lib/nav";

// Landing nav link (Dec 22): signed-in users get the Desk at `/`, so the
// header needs a way to reach the landing. The About pill is part of the
// always-rendered nav row — not inside the signed-in / signed-out
// conditional — so it is visible in both states. The logo still goes to
// `/`, and `/` routing itself is unchanged (see src/lib/home.test.ts).
function html(): string {
  return renderToStaticMarkup(
    <CurrencyProvider>
      <SiteHeader />
    </CurrencyProvider>,
  );
}

test("header has an About nav item pointing at the landing route", () => {
  const rendered = html();
  assert.match(rendered, /href="\/about"/);
  assert.match(rendered, />About</);
});

test("header About link sits outside the sign-in conditional", () => {
  // The pills render from HEADER_PILL_LINKS, which is module data — never
  // inside the auth conditional — and in the JSX the <nav> renders before
  // the auth block is placed.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const navAt = source.indexOf("headerPills.map");
  const authAt = source.indexOf("authBlock(false)");
  assert.ok(navAt > 0, "pill nav render missing from account-menu source");
  assert.ok(authAt > 0, "auth block placement missing from account-menu source");
  assert.ok(navAt < authAt, "nav must render before (outside) the sign-in conditional");
  assert.ok(HEADER_PILL_LINKS.some((link) => link.href === "/about"), "About must be a header pill");
});

test("header logo still links to the homepage", () => {
  const rendered = html();
  assert.match(rendered, /href="\/"/);
  assert.match(rendered, /Charsi/);
});

test("header keeps the existing nav pills", () => {
  const rendered = html();
  for (const href of ["/trades", "/collection", "/wishlist", "/listings", "/account"]) {
    assert.ok(rendered.includes(`href="${href}"`), `missing nav pill: ${href}`);
  }
});

test("header has a Seller Dashboard pill, visible to everyone", () => {
  const rendered = html();
  assert.ok(rendered.includes('href="/account/seller"'), "missing Seller Dashboard pill");
  assert.match(rendered, /Seller Dashboard/);
});

test("header has a hamburger menu button, closed by default", () => {
  const rendered = html();
  assert.match(rendered, /aria-expanded="false"/);
  assert.match(rendered, /aria-controls="site-menu"/);
  assert.match(rendered, />Menu</);
  // The menu panel is not rendered until the button opens it.
  assert.ok(!rendered.includes('id="site-menu"'), "menu panel must not render while closed");
});

test("hamburger menu holds every link — desktop pills are the short list", () => {
  assert.ok(MENU_LINKS.length > HEADER_PILL_LINKS.length, "menu must hold more than the pill row");
  for (const href of ["/servers", "/servers/digests", "/account/listings", "/account/orders", "/support/tickets"]) {
    assert.ok(MENU_LINKS.some((link) => link.href === href), `menu missing: ${href}`);
  }
});

test("hamburger menu renders grouped sections with icons, not one flat list", () => {
  // The panel only renders once opened, so this is a source check like the
  // pill/auth placement test above: the menu renders MENU_SECTIONS with a
  // heading per group and an icon per row.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("MENU_SECTIONS.map"), "menu must render grouped sections");
  assert.ok(source.includes("section.heading"), "menu must show a heading per group");
  assert.ok(source.includes("<link.icon"), "menu rows must show the link icon");
});

test("mobile menu puts the avatar/auth block at the top, above the nav sections", () => {
  // Dan, Dec 25: the avatar sat at the bottom of a long nav list, out of
  // sight. The panel only renders once opened, so this is a source check:
  // inside the site-menu panel the auth block comes before the sections.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const panelAt = source.indexOf('id="site-menu"');
  const authAt = source.indexOf("{authBlock(true)}", panelAt);
  const sectionsAt = source.indexOf("MENU_SECTIONS.map", panelAt);
  assert.ok(panelAt > 0, "menu panel missing from account-menu source");
  assert.ok(authAt > 0, "auth block missing from menu panel");
  assert.ok(sectionsAt > 0, "grouped sections missing from menu panel");
  assert.ok(authAt < sectionsAt, "avatar/auth block must sit above the nav sections in the mobile menu");
});
