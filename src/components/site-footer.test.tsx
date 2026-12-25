import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteFooter } from "./site-footer";
import { NAV_LINKS } from "../lib/nav";

// Site-wide footer (§38.3): the full site map, grouped, plus the Desk
// attribution line verbatim.
function html(): string {
  return renderToStaticMarkup(<SiteFooter />);
}

test("footer links every page on the site", () => {
  const rendered = html();
  for (const link of NAV_LINKS) {
    assert.ok(rendered.includes(`href="${link.href}"`), `footer missing: ${link.href}`);
    assert.ok(rendered.includes(link.label), `footer missing label: ${link.label}`);
  }
});

test("footer groups the map under section headings", () => {
  const rendered = html();
  for (const heading of ["Marketplace", "Your account", "Support &amp; info"]) {
    assert.ok(rendered.includes(heading), `footer missing section: ${heading}`);
  }
});

test("footer shows an icon next to every link", () => {
  const rendered = html();
  const icons = rendered.match(/<svg/g) ?? [];
  assert.ok(icons.length >= NAV_LINKS.length, `footer should render an icon per link, found ${icons.length}`);
});

test("footer keeps the Desk attribution line", () => {
  const rendered = html();
  assert.match(rendered, /Card data and images are © Pokémon/);
  assert.match(rendered, /Charsi isn’t affiliated with them/);
});
