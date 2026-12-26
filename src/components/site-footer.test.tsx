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

test("footer shows trimmed detail as a tooltip, not as visible text", () => {
  // IA slice 4: blurbs are one short line; the longer detail is a "?"
  // tooltip on the link. The tooltip content only renders when opened,
  // so the static markup must carry the trigger but not the detail.
  const rendered = html();
  assert.ok(rendered.includes('aria-label="More about Add your server"'), "Add your server must carry its fee detail as a tooltip trigger");
  assert.ok(!rendered.includes("Then $19/mo"), "fee detail must not be visible footer text");
  assert.ok(rendered.includes("Enlist your Discord server — free 30-day pilot."), "the trimmed blurb itself must still render");
});

test("footer lists the slice-4 additions in their groups", () => {
  const rendered = html();
  assert.ok(rendered.includes('href="/sealed"'), "footer must link Sealed products");
  assert.ok(rendered.includes("Sealed products"), "footer must label Sealed products");
  assert.ok(rendered.includes('href="/claims"'), "footer must link the Claim queue");
  assert.ok(rendered.includes('href="/developers"'), "footer must link Developers");
});

// Commit SHA in the footer: the short SHA of the commit serving the page,
// baked in at build time (next.config.ts: VERCEL_GIT_COMMIT_SHA, else local
// git HEAD, else "dev") — never the full 40-char SHA.
test("footer shows the short build SHA, never the full SHA", () => {
  const previous = process.env.NEXT_PUBLIC_COMMIT_SHA;
  process.env.NEXT_PUBLIC_COMMIT_SHA = "abcdef1234567890abcdef1234567890abcdef12";
  try {
    const rendered = html();
    assert.ok(rendered.includes("Build abcdef1"), "footer must show the 7-char short SHA");
    assert.ok(!rendered.includes("abcdef1234567890"), "footer must never show the full 40-char SHA");
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_COMMIT_SHA;
    else process.env.NEXT_PUBLIC_COMMIT_SHA = previous;
  }
});

test("footer falls back to dev with no build SHA", () => {
  const previous = process.env.NEXT_PUBLIC_COMMIT_SHA;
  delete process.env.NEXT_PUBLIC_COMMIT_SHA;
  try {
    assert.ok(html().includes("Build dev"), "footer must show 'dev' when no SHA was baked in");
  } finally {
    if (previous !== undefined) process.env.NEXT_PUBLIC_COMMIT_SHA = previous;
  }
});
