import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SignInButton, SiteHeader } from "./account-menu";
import { CurrencyProvider } from "./currency";
import { Pressable } from "./ui/ripple";
import { HEADER_PILL_LINKS, MENU_LINKS } from "../lib/nav";

// Landing nav link (Dec 22): the Desk lives at `/` for everyone since
// Dec 25, so the header needs a way to reach the landing at /about. The
// About pill is part of the always-rendered nav row — not inside the
// signed-in / signed-out conditional — so it is visible in both states.
// The logo still goes to `/`, and `/` routing itself is pinned by
// src/app/page.test.tsx.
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
  // Dan, Dec 25: the word "Menu" is gone — the button is three bars
  // that animate into an X when open. The accessible name carries it.
  assert.match(rendered, /aria-label="Menu"/);
  assert.ok(!rendered.includes(">Menu<"), "menu button must not show the word Menu");
  assert.ok(!rendered.includes(">Close menu<"), "menu button must not show the words Close menu");
  const bars = rendered.match(/h-\[2px\]/g) ?? [];
  assert.equal(bars.length, 3, "hamburger must render three bars");
  // The menu panel is not rendered until the button opens it.
  assert.ok(!rendered.includes('id="site-menu"'), "menu panel must not render while closed");
});

test("hamburger bars animate into an X when the menu opens", () => {
  // The open state is client-side, so this is a source check: the outer
  // bars shift ±5px (bar centers are 5px apart: 2px bar + 3px gap) and
  // rotate 45°, the middle bar fades out.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("translate-y-[5px] rotate-45"), "top bar must shift down and rotate into the X");
  assert.ok(source.includes("opacity-0"), "middle bar must fade out when open");
  assert.ok(source.includes("-translate-y-[5px] -rotate-45"), "bottom bar must shift up and rotate into the X");
});

test("header row shows the signed-in user's avatar next to the hamburger", () => {
  // Dan, Dec 25: the avatar belongs in the top nav too, not just at
  // the top of the mobile menu. The header row is server-rendered
  // before /api/me resolves, so this is a source check: a signed-in
  // only avatar link sits in the row after the bell and before the
  // hamburger button, mobile-only (desktop already shows avatar +
  // name in the row via authBlock).
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const bellAt = source.indexOf("<NotificationBell />");
  const avatarAt = source.indexOf("aria-label={`${me.user.name}'s seller profile`}", bellAt);
  const buttonAt = source.indexOf('aria-controls="site-menu"', bellAt);
  assert.ok(bellAt > 0, "bell missing from header row");
  assert.ok(avatarAt > 0, "header avatar link missing from header row");
  assert.ok(buttonAt > 0, "hamburger button missing from header row");
  assert.ok(bellAt < avatarAt && avatarAt < buttonAt, "header avatar must sit after the bell and before the hamburger");
  const avatarTag = source.slice(source.lastIndexOf("{known && me?.user ?", avatarAt), avatarAt + 200);
  assert.ok(avatarTag.includes("md:hidden"), "header avatar is mobile-only — desktop already shows it in the row");
});

test("header avatar truncates a long username with an ellipsis", () => {
  // Dan, Dec 25 ~03:31am: a super-long username must not crowd the
  // header — it truncates. The link can shrink (min-w-0) and the name
  // span is capped, so the avatar stays visible and the name shortens.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const bellAt = source.indexOf("<NotificationBell />");
  const avatarAt = source.indexOf("aria-label={`${me.user.name}'s seller profile`}", bellAt);
  assert.ok(avatarAt > 0, "header avatar link missing from header row");
  // The link's classes sit before the aria-label in the JSX, so the
  // block starts at the conditional that opens the avatar link.
  const block = source.slice(source.lastIndexOf("{known && me?.user ?", avatarAt), avatarAt + 1200);
  assert.ok(block.includes("min-w-0"), "header avatar link must be allowed to shrink");
  assert.ok(block.includes("max-w-24 truncate"), "header username must be capped and truncated with an ellipsis");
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

test("SignInButton renders the Discord sign-in link", () => {
  const rendered = renderToStaticMarkup(<SignInButton />);
  assert.match(rendered, /href="\/api\/auth\/discord"/);
  assert.match(rendered, /Sign in with Discord/);
});

test("signed-out pages use the sign-in button, never the header nav cluster", () => {
  // Dan, Dec 25: My Listings' signed-out notice rendered <AccountMenu />
  // — the whole header nav cluster, hamburger pill included — so on
  // mobile the pill sat inside the page where the sign-in button
  // belongs, and no working sign-in link rendered at all (the menu's
  // auth block server-renders a skeleton until /api/me resolves). The
  // pill belongs only in the header (SiteHeader); signed-out pages use
  // <SignInButton />. Scan every page and component for a stray usage.
  const roots = [new URL("../app/", import.meta.url), new URL("./", import.meta.url)];
  const offenders: string[] = [];
  const visit = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) visit(new URL(`${entry.name}/`, dir));
      else if (entry.isFile() && entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx") && entry.name !== "account-menu.tsx") {
        const file = new URL(entry.name, dir);
        if (readFileSync(file, "utf8").includes("<AccountMenu")) offenders.push(file.pathname);
      }
    }
  };
  for (const root of roots) visit(root);
  assert.deepEqual(offenders, [], `AccountMenu leaked into page content: ${offenders.join(", ")}`);
});

test("mobile menu panel is a distinct surface with a viewport-capped height", () => {
  // Dan, Dec 25: the open menu's bg matched the page behind it, so the
  // panel had no visible edge and the content under it looked clipped.
  // The panel must be a clearly lighter surface with a visible border,
  // rounded bottom, and a heavy shadow — and its height must be capped
  // at the viewport minus the measured header, so the last item is
  // never cut off below the fold.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const panelAt = source.indexOf('id="site-menu"');
  assert.ok(panelAt > 0, "menu panel missing from account-menu source");
  const panelTag = source.slice(panelAt, source.indexOf(">", panelAt));
  assert.ok(panelTag.includes("bg-[#2e2620]"), "menu panel must use a clearly lighter surface than the page");
  assert.ok(!panelTag.includes("bg-[#14110e]"), "menu panel must not reuse the page background");
  assert.ok(panelTag.includes("border border-white/15"), "menu panel must have a visible border");
  assert.ok(panelTag.includes("rounded-b-2xl"), "menu panel must have a rounded bottom edge");
  assert.ok(panelTag.includes("shadow-2xl"), "menu panel must lift off the page with a heavy shadow");
  assert.ok(panelTag.includes("max-h-[calc(100dvh-var(--site-header-height,9rem))]"), "menu height must be capped at the viewport minus the measured header");
  assert.ok(panelTag.includes("overflow-y-auto"), "menu must scroll within the viewport when its content is taller");
});

test("header wordmark carries the brand mark, the same file as the favicon", () => {
  // Brand slice (Dec 25): the header logo and the tab icon are
  // literally the same mark — the ball-on-anvil SVG from src/app/icon.svg.
  const rendered = html();
  assert.match(rendered, /<img[^>]*src="\/icon\.svg"[^>]*>/);
  assert.match(rendered, /href="\/"[^>]*>[\s\S]*?Charsi/);
});

// Header active state (Dan, Dec 26): the current nav item — and its
// group, when the page is nested — reads as active in the desktop pill
// row and in the mobile menu. The mapping lives in one resolver
// (src/lib/nav.ts, resolveActiveNav) so every surface agrees; the
// header reads the current route with usePathname.

test("header resolves the active nav item from the current route", () => {
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("usePathname"), "header must read the current route with usePathname");
  assert.ok(source.includes("resolveActiveNav"), "header must resolve the active item through the shared nav resolver");
  assert.ok(source.includes("usePathname()"), "header must call usePathname, not read the route another way");
});

test("desktop pills mark the active item with aria-current and the gold treatment", () => {
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const navAt = source.indexOf("headerPills.map");
  assert.ok(navAt > 0, "pill nav render missing from account-menu source");
  const block = source.slice(navAt, source.indexOf("</nav>", navAt));
  assert.ok(block.includes('aria-current={isActive ? (active.exact ? "page" : true) : undefined}'), "active pill must take aria-current page when exact, true when it stands in for its group");
  assert.ok(block.includes("border-[#d4a574] bg-[#d4a574]/15"), "active pill must use the site's gold active treatment");
});

test("mobile menu marks the active item and its group", () => {
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const panelAt = source.indexOf('id="site-menu"');
  assert.ok(panelAt > 0, "menu panel missing from account-menu source");
  const block = source.slice(panelAt);
  assert.ok(block.includes("activeNav?.group === section.heading"), "menu must mark the section holding the active item");
  assert.ok(block.includes('aria-current={isActive ? (active.exact ? "page" : true) : undefined}'), "active menu row must take aria-current page when exact, true when it stands in for its group");
  assert.ok(block.includes("bg-[#d4a574]/15"), "active menu row must use the gold active treatment");
});

test("active treatment never changes a link's size — no layout jump on activation", () => {
  // The active pill/row changes background + border colour only: same
  // height, padding, border width, radius and font weight as idle, so
  // navigating never reflows the header. The group dot in the menu
  // heading is always rendered (transparent when idle), so the heading
  // text never shifts either.
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const navAt = source.indexOf("headerPills.map");
  const pillBlock = source.slice(navAt, source.indexOf("</nav>", navAt));
  const activePill = pillBlock.slice(pillBlock.indexOf('? "inline-flex'), pillBlock.indexOf('"', pillBlock.indexOf('? "inline-flex') + 3));
  const idlePill = pillBlock.slice(pillBlock.indexOf(': "inline-flex'), pillBlock.indexOf('"', pillBlock.indexOf(': "inline-flex') + 3));
  for (const sizing of ["h-8", "px-3", "rounded-full", "border"]) {
    assert.ok(activePill.includes(sizing), `active pill must keep ${sizing}`);
    assert.ok(idlePill.includes(sizing), `idle pill must keep ${sizing}`);
  }
  assert.ok(!activePill.includes("font-medium") && !activePill.includes("font-bold"), "active pill must not change font weight");
  assert.ok(!pillBlock.includes("font-medium"), "pill row must not change font weight on activation");
  const panelAt = source.indexOf('id="site-menu"');
  const menuBlock = source.slice(panelAt);
  assert.ok(menuBlock.includes('bg-transparent'), "menu heading dot must render transparent when idle, so the text never shifts");
});

test("server render carries no active state — it lights up on hydration", () => {
  // usePathname is null without a router context, so the static render
  // must not claim any item is current (and must not crash).
  const rendered = html();
  assert.ok(!rendered.includes("aria-current"), "server-rendered header must not mark anything active before hydration");
  assert.ok(!rendered.includes("bg-[#d4a574]/15"), "server-rendered header must not show the active treatment before hydration");
});

test("Pressable forwards aria-current to its anchor", () => {
  const rendered = renderToStaticMarkup(
    <Pressable href="/account" sameTab aria-current="page" className="x">
      Account
    </Pressable>,
  );
  assert.match(rendered, /aria-current="page"/);
  assert.match(rendered, /href="\/account"/);
  const plain = renderToStaticMarkup(
    <Pressable href="/about" sameTab className="x">
      About
    </Pressable>,
  );
  assert.ok(!plain.includes("aria-current"), "Pressable without aria-current must not render the attribute");
});
