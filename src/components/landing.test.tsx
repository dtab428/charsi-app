import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LandingPage } from "./landing";

// The landing lives at /about (slice 25) and is the slice 11 sign-up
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

test("landing offers the Desk without signing in", () => {
  // Dec 25, Dan: the Desk needs no account, so the hero offers it
  // directly — a visitor can try it before ever signing in. Sign-in
  // stays offered (above) for saving to a collection or wishlist.
  const rendered = html();
  assert.match(rendered, /Try the Desk/);
  assert.match(rendered, /href="\/"/);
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
  assert.match(rendered, /Members use the site free/);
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

test("landing mobile menu panel is a distinct surface with a viewport-capped height", () => {
  // Dan, Dec 25: the open landing menu's bg matched the page behind
  // it, so the panel had no visible edge and the hero's "See the tour"
  // pill half-covered under it looked clipped instead of covered.
  // Same treatment as the site menu: clearly lighter surface, visible
  // border, rounded bottom, heavy shadow, height capped at the
  // viewport so nothing can run past the fold.
  const source = readFileSync(new URL("./landing.tsx", import.meta.url), "utf8");
  const panelAt = source.indexOf('id="landing-menu"');
  assert.ok(panelAt > 0, "menu panel missing from landing source");
  const panelTag = source.slice(panelAt, source.indexOf(">", panelAt));
  assert.ok(panelTag.includes("bg-[#2e2620]"), "menu panel must use a clearly lighter surface than the page");
  assert.ok(!panelTag.includes("bg-[#14110e]"), "menu panel must not reuse the page background");
  assert.ok(panelTag.includes("border border-white/15"), "menu panel must have a visible border");
  assert.ok(panelTag.includes("rounded-b-2xl"), "menu panel must have a rounded bottom edge");
  assert.ok(panelTag.includes("shadow-2xl"), "menu panel must lift off the page with a heavy shadow");
  assert.ok(panelTag.includes("max-h-[calc(100dvh-var(--site-header-height,9rem))]"), "menu height must be capped at the viewport minus the header");
  assert.ok(panelTag.includes("overflow-y-auto"), "menu must scroll within the viewport when its content is taller");
});

test("landing hamburger is three bars that animate into an X, not the word Menu", () => {
  // Dan, Dec 25: same treatment as the site header — the word "Menu"
  // is gone, the button is a pill with three bars, and the accessible
  // name carries it. The button renders closed in SSR, so the render
  // check covers the closed state and the source check the open state.
  const rendered = html();
  assert.match(rendered, /aria-label="Menu"/);
  assert.match(rendered, /aria-controls="landing-menu"/);
  assert.ok(!rendered.includes(">Menu<"), "landing menu button must not show the word Menu");
  assert.ok(!rendered.includes(">Close menu<"), "landing menu button must not show the words Close menu");
  const bars = rendered.match(/h-\[2px\]/g) ?? [];
  assert.equal(bars.length, 3, "landing hamburger must render three bars");
  const source = readFileSync(new URL("./landing.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("translate-y-[5px] rotate-45"), "top bar must shift down and rotate into the X");
  assert.ok(source.includes("-translate-y-[5px] -rotate-45"), "bottom bar must shift up and rotate into the X");
});
