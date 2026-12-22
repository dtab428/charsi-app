// The site header wraps to a different height at different widths — one
// row (~61px) on desktop, two or three rows of nav pills under the logo
// (~180px+) at phone widths, more when signed in with a long name — so no
// hard-coded `top-*` offset can clear it everywhere. Round 3 (Dec 21)
// assumed two rows (top-36, 144px); at ~390px the header is taller than
// that, so the sticky desk nav slid underneath it (the header is z-30,
// the nav z-20) and vanished while scrolling.
//
// Instead of guessing again, the header measures itself and publishes its
// real height as a CSS variable on the document root. The sticky desk nav
// and the card jump anchors read that variable, so the offset tracks the
// header at every width, in either sign-in state, and after font loading
// or a resize — with no magic number left to drift.
export const SITE_HEADER_HEIGHT_VAR = "--site-header-height";

/** Fallback used before the header has measured itself (first paint, or
 * no JS): the wrapped two-row header, 9rem — the same offset round 3 used. */
export const SITE_HEADER_HEIGHT_FALLBACK = "9rem";

/** Publish a measured header height (px) as the shared CSS variable. */
export function setSiteHeaderHeight(
  root: { style: { setProperty: (name: string, value: string) => void } },
  heightPx: number,
): void {
  root.style.setProperty(SITE_HEADER_HEIGHT_VAR, `${Math.max(0, Math.round(heightPx))}px`);
}
