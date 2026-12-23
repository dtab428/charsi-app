import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteHeader } from "./account-menu";
import { CurrencyProvider } from "./currency";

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
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  const aboutAt = source.indexOf('href="/about"');
  const conditionalAt = source.indexOf("known && me?.user");
  assert.ok(aboutAt > 0, "About link missing from account-menu source");
  assert.ok(conditionalAt > 0, "sign-in conditional missing from account-menu source");
  assert.ok(aboutAt < conditionalAt, "About link must render before (outside) the sign-in conditional");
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
