import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketplaceMark, MarketplaceSprite } from "./marketplace-logos";

test("marketplace logos: the sprite defines the eBay logo once", () => {
  const rendered = renderToStaticMarkup(<MarketplaceSprite />);
  assert.match(rendered, /id="charsi-logo-ebay"/);
  assert.match(rendered, /<path d="M6\.056/);
  assert.match(rendered, /fill="#E53238"/);
});

test("marketplace logos: eBay and SoldComps rows reference the sprite, never inline it", () => {
  const ebay = renderToStaticMarkup(<MarketplaceMark source="ebay" />);
  assert.match(ebay, /aria-label="eBay"/);
  assert.match(ebay, /<use href="#charsi-logo-ebay"/);
  assert.doesNotMatch(ebay, /<path/);
  // No viewBox on the <use> svg: an outer viewBox shifts the origin
  // and <use>'s default 100% viewport sits at (0,0), so the glyph
  // rendered as a clipped sliver at 390px (Dec 25). Explicit size.
  assert.doesNotMatch(ebay, /viewBox/);
  assert.match(ebay, /h-\[13px\] w-\[35px\]/);
  const soldcomps = renderToStaticMarkup(<MarketplaceMark source="soldcomps" />);
  assert.match(soldcomps, /aria-label="eBay"/);
  assert.match(soldcomps, /<use href="#charsi-logo-ebay"/);
});

test("marketplace logos: venues without a clean logo get a text mark", () => {
  for (const [source, label] of [
    ["alt", "Alt"],
    ["fanatics", "Fanatics"],
    ["goldin", "Goldin"],
    ["heritage", "Heritage"],
  ] as const) {
    const rendered = renderToStaticMarkup(<MarketplaceMark source={source} />);
    assert.match(rendered, new RegExp(`aria-label="${label}"`));
    assert.match(rendered, new RegExp(`>${label}<`));
    assert.doesNotMatch(rendered, /<use/);
  }
});

test("marketplace logos: unknown venues fall back to their plain label", () => {
  const rendered = renderToStaticMarkup(<MarketplaceMark source="cardmarket" />);
  assert.match(rendered, /cardmarket/);
  assert.doesNotMatch(rendered, /<use/);
});
