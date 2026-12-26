// The Charsi brand mark as renderable JSX for the generated raster
// icons (brand slice, Dec 25). Same geometry as MARK_SVG in
// src/lib/brand-mark.ts (and src/app/icon.svg), restructured for
// satori: no clipPath — the ball's dark band is a path whose edges
// follow the circle's own arcs, and the halves are drawn as separate
// shapes. A data-URI <img> of the SVG does NOT work here (satori
// chokes on it at build time), so the drawing is inline.
// `padded` renders the mark at 80% on the tile background: the
// maskable PWA icon, whose content must survive any OS mask shape.
export function BrandMarkImage({ size, padded = false }: { size: number; padded?: boolean }) {
  const inner = padded ? Math.round(size * 0.8) : size;
  return (
    <div
      style={{
        width: size,
        height: size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#14110e",
      }}
    >
      <svg width={inner} height={inner} viewBox="0 0 64 64">
        <defs>
          <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2a231c" />
            <stop offset="1" stopColor="#14110e" />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="62" height="62" rx="14" fill="url(#tile)" stroke="#d4a574" strokeOpacity="0.3" strokeWidth="1" />
        <path
          d="M 8.5 48 L 17 44.5 L 46 44.5 L 46 47.4 L 40 47.4 L 37.5 51.8 L 43 56 L 43 58.6 L 21 58.6 L 21 56 L 26.5 51.8 L 24 47.4 L 16.5 47.4 Z"
          fill="#d4a574"
          stroke="#14110e"
          strokeOpacity="0.55"
          strokeWidth="0.75"
          strokeLinejoin="round"
        />
        <path d="M 30.5 49.6 L 30.5 55.4 M 30.5 52 L 34 49.6" fill="none" stroke="#14110e" strokeWidth="1.3" strokeLinecap="round" />
        <circle cx="32" cy="27.5" r="16.5" fill="#f3ecdf" />
        <path d="M 15.5 27.5 A 16.5 16.5 0 0 1 48.5 27.5 Z" fill="#b4503c" />
        <path
          d="M 15.66 25.2 L 48.34 25.2 A 16.5 16.5 0 0 1 48.34 29.8 L 15.66 29.8 A 16.5 16.5 0 0 1 15.66 25.2 Z"
          fill="#14110e"
        />
        <ellipse cx="24.5" cy="18.5" rx="6.5" ry="3" fill="#ffffff" opacity="0.16" transform="rotate(-30 24.5 18.5)" />
        <circle cx="32" cy="27.5" r="16.5" fill="none" stroke="#14110e" strokeOpacity="0.45" strokeWidth="1" />
        <circle cx="32" cy="27.5" r="4.8" fill="#d4a574" stroke="#14110e" strokeWidth="1.4" />
        <circle cx="32" cy="27.5" r="1.8" fill="#14110e" />
      </svg>
    </div>
  );
}
