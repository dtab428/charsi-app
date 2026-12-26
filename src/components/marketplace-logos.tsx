"use client";

/**
 * Marketplace marks for sale rows (Dec 25, 2026 — Dan: the logo,
 * not the word, and never the same SVG inlined per row).
 *
 * Each real logo is defined ONCE here, in <MarketplaceSprite>, and
 * every row re-references it with <use> — the sprite renders once
 * per list, so a 29-row panel carries one copy of the path data.
 *
 * Only eBay has a clean lightweight SVG available (Simple Icons,
 * CC0 — the lowercase wordmark as a single path, filled eBay red).
 * Fanatics, Alt, Goldin, and Heritage have no clean single-path
 * logo in the same set, so they get a tasteful text mark instead:
 * the brand name in its own colour, semibold, no box behind it —
 * never a white tile on the dark theme. Unknown venues fall back
 * to their plain label. The mark is the venue's identity in the
 * row; the row never spells the venue name out in sentence text.
 */
const EBAY_PATH =
  "M6.056 12.132v-4.92h1.2v3.026c.59-.703 1.402-.906 2.202-.906 1.34 0 2.828.904 2.828 2.855 0 .233-.015.457-.06.668.24-.953 1.274-1.305 2.896-1.344.51-.018 1.095-.018 1.56-.018v-.135c0-.885-.556-1.244-1.53-1.244-.72 0-1.245.3-1.305.81h-1.275c.136-1.29 1.5-1.62 2.686-1.62 1.064 0 1.995.27 2.415 1.02l-.436-.84h1.41l2.055 4.125 2.055-4.126H24l-3.72 7.305h-1.346l1.07-2.04-2.33-4.38c.13.255.2.555.2.93v2.46c0 .346.01.69.04 1.005H16.8a6.543 6.543 0 01-.046-.765c-.603.734-1.32.96-2.32.96-1.48 0-2.272-.78-2.272-1.695 0-.15.015-.284.037-.405-.3 1.246-1.36 2.086-2.767 2.086-.87 0-1.694-.315-2.2-.93 0 .24-.015.494-.04.734h-1.18c.02-.39.04-.855.04-1.245v-1.05h-4.83c.065 1.095.818 1.74 1.853 1.74.718 0 1.355-.3 1.568-.93h1.24c-.24 1.29-1.61 1.725-2.79 1.725C.95 15.009 0 13.822 0 12.232c0-1.754.982-2.91 3.116-2.91 1.688 0 2.93.886 2.94 2.806v.005zm9.137.183c-1.095.034-1.77.233-1.77.95 0 .465.36.97 1.305.97 1.26 0 1.935-.69 1.935-1.814v-.13c-.45 0-.99.006-1.484.022h.012zm-6.06 1.875c1.11 0 1.876-.806 1.876-2.02s-.768-2.02-1.893-2.02c-1.11 0-1.89.806-1.89 2.02s.765 2.02 1.875 2.02h.03zm-4.35-2.514c-.044-1.125-.854-1.546-1.725-1.546-.944 0-1.694.474-1.815 1.546z";

/** The sprite: render once per list, before the rows that reference it.
 * The symbol's viewBox crops the 24x24 canvas to the wordmark band
 * (y 6.8–15.6, with room for the 'b' ascender and the 'y' descender).
 * The <use> svg below carries NO viewBox of its own — an outer
 * viewBox shifts the coordinate origin, and <use> defaults to a
 * 100% viewport at (0,0), so the glyph would render as a sliver
 * (seen at 390px, Dec 25). Explicit width/height instead. */
export function MarketplaceSprite() {
  return (
    <svg aria-hidden="true" focusable="false" width="0" height="0" style={{ position: "absolute" }}>
      <defs>
        <symbol id="charsi-logo-ebay" viewBox="0 6.8 24 8.8">
          <path d={EBAY_PATH} fill="#E53238" />
        </symbol>
      </defs>
    </svg>
  );
}

/** Text mark for a venue with no clean logo: brand name, brand colour, no box. */
const TEXT_MARKS: Record<string, { label: string; className: string }> = {
  alt: { label: "Alt", className: "text-[#f3ecdf]" },
  fanatics: { label: "Fanatics", className: "text-[#9db8e8]" },
  goldin: { label: "Goldin", className: "text-[#d4a574]" },
  heritage: { label: "Heritage", className: "text-[#e8a09a]" },
  charsi_internal: { label: "Charsi", className: "text-[#d4a574]" },
  charsi: { label: "Charsi", className: "text-[#d4a574]" },
};

/**
 * One venue's mark for a sale row: the real logo where one exists,
 * a text mark otherwise. SoldComps rows are eBay sales (the
 * SoldComps feed is eBay sold data), so they carry the eBay mark.
 */
export function MarketplaceMark({ source }: { source: string }) {
  const key = source.toLowerCase();
  if (key === "ebay" || key === "soldcomps") {
    return (
      <svg role="img" aria-label="eBay" className="h-[13px] w-[35px] shrink-0">
        <use href="#charsi-logo-ebay" />
      </svg>
    );
  }
  const mark = TEXT_MARKS[key];
  if (mark) {
    return (
      <span aria-label={mark.label} className={`shrink-0 text-xs font-semibold tracking-tight ${mark.className}`}>
        {mark.label}
      </span>
    );
  }
  return (
    <span aria-label={source} className="shrink-0 text-xs font-semibold tracking-tight text-[#b3a694]">
      {source}
    </span>
  );
}
