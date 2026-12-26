// The site header wraps to a different height at different widths —
// two rows (~101px) on desktop too, now that the header cluster
// (currency, bell, messages, seven pills, avatar + sign out) is wider
// than the 1200px-capped container, and two or three rows of nav pills
// under the logo (~180px+) at phone widths, more when signed in with a
// long name — so no hard-coded `top-*` offset can clear it everywhere.
// Round 3 (Dec 21) assumed two rows (top-36, 144px); at ~390px the
// header is taller than that, so the sticky desk nav slid underneath
// it (the header is z-30, the nav z-20) and vanished while scrolling.
// Round 5 (Dec 25) was the same failure on desktop: the lg:top-16
// override assumed a single-row desktop header that no longer exists.
//
// Instead of guessing again, the header measures itself and publishes its
// real height as a CSS variable on the document root. The sticky desk nav
// and the card jump anchors read that variable, so the offset tracks the
// header at every width, in either sign-in state, and after font loading
// or a resize — with no magic number left to drift.
export const SITE_HEADER_HEIGHT_VAR = "--site-header-height";

/** Fallback used before the header has measured itself (first paint, or
 * no JS): the wrapped two-row header, 9rem — the same offset round 3 used.
 * Narrow phones (480px and under) wrap to three rows (~179px), so
 * globals.css raises the fallback to 12rem there; this constant is the
 * above-480px value only. */
export const SITE_HEADER_HEIGHT_FALLBACK = "9rem";

/** Pre-measure fallback at 480px and under, where the header wraps to
 * three rows (~179px at 320–390px, signed out or in). 12rem clears it
 * with 13px to spare; the measured inline value takes over as soon as
 * SiteHeader runs. */
export const SITE_HEADER_HEIGHT_FALLBACK_NARROW = "12rem";

/** Publish a measured header height (px) as the shared CSS variable. */
export function setSiteHeaderHeight(
  root: { style: { setProperty: (name: string, value: string) => void } },
  heightPx: number,
): void {
  root.style.setProperty(SITE_HEADER_HEIGHT_VAR, `${Math.max(0, Math.round(heightPx))}px`);
}
