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
  assert.match(rendered, /\$19\/mo \+ 2% per sale/);
  assert.match(rendered, /paid by the seller/);
});

test("landing animated panels reserve fixed height so loops cannot shift layout", () => {
  const rendered = html();
  // Hero stage and every tour-scene panel carry a min-height.
  assert.match(rendered, /min-h-\[320px\]/);
  assert.match(rendered, /min-h-\[280px\]/);
});

test("landing CSS defines the keyframe loops and respects reduced motion", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const keyframe of [
    "landing-hero-message",
    "landing-hero-listing",
    "landing-node",
    "landing-digest",
    "landing-step",
    "landing-sparkle",
    "landing-float",
    "landing-drift",
    "desk-enter",
  ]) {
    assert.ok(css.includes(`@keyframes ${keyframe}`), `missing keyframe ${keyframe}`);
  }
  assert.ok(css.includes("prefers-reduced-motion: reduce"), "missing reduced-motion handling");
  assert.ok(css.includes("animation: none"), "reduced motion must disable the loops");
  // The polish loops must also be switched off under reduced motion.
  const reduced = css.slice(css.indexOf("prefers-reduced-motion: reduce"));
  for (const cls of ["landing-sparkle", "landing-float", "landing-drift", "desk-enter"]) {
    assert.ok(reduced.includes(cls), `reduced motion must disable .${cls}`);
  }
});

test("landing renders twinkling sparkle SVGs in the hero", () => {
  const rendered = html();
  const sparkles = rendered.match(/landing-sparkle/g) ?? [];
  // Hero (5) + final CTA (3): the page must read as animated at a glance.
  assert.ok(sparkles.length >= 8, `expected at least 8 sparkle SVGs, found ${sparkles.length}`);
  assert.match(rendered, /<svg[^>]*landing-sparkle/);
  assert.match(rendered, /landing-float/);
});

test("signed-in Desk fades in once on mount", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.ok(css.includes(".desk-enter"), "missing .desk-enter class");
  assert.ok(css.includes("animation: desk-enter 0.45s ease-out both"), "desk-enter must be a short one-shot");
});
