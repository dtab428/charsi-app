import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LandingPage } from "./landing";

// The landing is the logged-out front door and the slice 11 sign-up
// funnel: the owner CTA must point at /servers/join wherever it appears,
// and members must always have a way to sign in with Discord.
function html(): string {
  return renderToStaticMarkup(<LandingPage />);
}

test("landing pitches turning Discord into a marketplace", () => {
  const rendered = html();
  assert.match(rendered, /Turning Discord into a marketplace/);
  assert.match(rendered, /Charsi reads the buy \/ sell \/ trade posts/);
});

test("landing links the owner CTA to the slice 11 sign-up flow", () => {
  const rendered = html();
  const joins = rendered.match(/href="\/servers\/join"/g) ?? [];
  // Header, hero, pricing strip, final CTA — the funnel must not dead-end.
  assert.ok(joins.length >= 4, `expected at least 4 join links, found ${joins.length}`);
  assert.match(rendered, /Add Charsi to your server/);
});

test("landing offers Discord sign-in", () => {
  const rendered = html();
  assert.ok((rendered.match(/href="\/api\/auth\/discord"/g) ?? []).length >= 2);
  assert.match(rendered, /Sign in with Discord/);
});

test("landing tours all five spec scenes", () => {
  const rendered = html();
  for (const scene of [
    "A post becomes a listing",
    "Ask the bot, get real comps",
    "The week, in one digest",
    "Checkout without leaving Discord",
    "One marketplace, every server",
  ]) {
    assert.ok(rendered.includes(scene), `missing tour scene: ${scene}`);
  }
});

test("landing uses a real example card and labels example prices", () => {
  const rendered = html();
  assert.match(rendered, /Karen’s Umbreon/);
  assert.match(rendered, /Example comps/);
  assert.match(rendered, /Example prices are illustrative/);
});

test("landing marks which scenes are live and which are rolling out", () => {
  const rendered = html();
  assert.match(rendered, /Live in beta/);
  assert.match(rendered, /Rolling out/);
});

test("landing states the owner pricing from the spec", () => {
  const rendered = html();
  assert.match(rendered, /Free 30-day pilot/);
  assert.match(rendered, /\$19\/mo \+ 1% per sale/);
  assert.match(rendered, /Members use Charsi free/);
  assert.match(rendered, /never sold to individual users/);
  assert.doesNotMatch(rendered, /Members never pay/);
});

test("landing animated panels reserve fixed height so loops cannot shift layout", () => {
  const rendered = html();
  // Hero stage and every tour-scene panel carry a min-height.
  assert.match(rendered, /min-h-\[320px\]/);
  assert.match(rendered, /min-h-\[280px\]/);
});

test("landing CSS defines the keyframe loops and respects reduced motion", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const keyframe of ["landing-hero-message", "landing-hero-listing", "landing-node", "landing-digest", "landing-step"]) {
    assert.ok(css.includes(`@keyframes ${keyframe}`), `missing keyframe ${keyframe}`);
  }
  assert.ok(css.includes("prefers-reduced-motion: reduce"), "missing reduced-motion handling");
  assert.ok(css.includes("animation: none"), "reduced motion must disable the loops");
});
