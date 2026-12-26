// The Charsi brand mark (brand slice, Dec 25): a Pokéball resting on a
// blacksmith's anvil — Pokémon + Diablo II, Innkeeper hearth palette.
// This string is the single source of truth for the mark's geometry:
// src/app/icon.svg must be byte-identical to it (pinned by a test in
// document-title-sync.test.tsx), and the generated raster icons
// (icon.tsx, apple-icon.tsx) render this same SVG, so every size of
// the brand is literally the same drawing.
export const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Charsi">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2a231c" />
      <stop offset="1" stop-color="#14110e" />
    </linearGradient>
    <clipPath id="ball">
      <circle cx="32" cy="27.5" r="16.5" />
    </clipPath>
  </defs>
  <!-- Tile: warm forge-dark, gold rim. Full-bleed so the mark reads on any
       tab bar (light or dark) and on a home screen. -->
  <rect x="1" y="1" width="62" height="62" rx="14" fill="url(#tile)" stroke="#d4a574" stroke-opacity="0.3" stroke-width="1" />
  <!-- Anvil: the blacksmith's, horn to the left, face under the ball.
       Long horn, narrow waist, flared base — the silhouette has to
       survive at 32px, so the taper is exaggerated. -->
  <path
    d="M 8.5 48 L 17 44.5 L 46 44.5 L 46 47.4 L 40 47.4 L 37.5 51.8 L 43 56 L 43 58.6 L 21 58.6 L 21 56 L 26.5 51.8 L 24 47.4 L 16.5 47.4 Z"
    fill="#d4a574" stroke="#14110e" stroke-opacity="0.55" stroke-width="0.75" stroke-linejoin="round"
  />
  <!-- Rune cut into the anvil waist: a small forge mark, an easter egg
       that only shows at larger sizes. -->
  <path d="M 30.5 49.6 L 30.5 55.4 M 30.5 52 L 34 49.6" fill="none" stroke="#14110e" stroke-width="1.3" stroke-linecap="round" />
  <!-- Pokéball resting on the anvil face. -->
  <g clip-path="url(#ball)">
    <path d="M 15.5 27.5 A 16.5 16.5 0 0 1 48.5 27.5 Z" fill="#b4503c" />
    <path d="M 15.5 27.5 A 16.5 16.5 0 0 0 48.5 27.5 Z" fill="#f3ecdf" />
    <rect x="14" y="25.2" width="36" height="4.6" fill="#14110e" />
    <ellipse cx="24.5" cy="18.5" rx="6.5" ry="3" fill="#ffffff" opacity="0.16" transform="rotate(-30 24.5 18.5)" />
  </g>
  <circle cx="32" cy="27.5" r="16.5" fill="none" stroke="#14110e" stroke-opacity="0.45" stroke-width="1" />
  <circle cx="32" cy="27.5" r="4.8" fill="#d4a574" stroke="#14110e" stroke-width="1.4" />
  <circle cx="32" cy="27.5" r="1.8" fill="#14110e" />
</svg>
`;
