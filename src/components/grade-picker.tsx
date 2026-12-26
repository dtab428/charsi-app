"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Company } from "@/lib/feed";

// ---------------------------------------------------------------------------
// Grader logos
// ---------------------------------------------------------------------------
// Simplified wordmark badges in each company's brand colors, drawn as
// inline SVG (no hotlinked images, nothing to 404). These are not the
// companies' official logo artwork — the letters are the recognizer,
// set in the brand's colors so a collector reads "PSA" / "BGS" at a
// glance instead of plain text. Keep them that way: if a real logo
// mark is ever licensed, swap the <text> for the artwork here and
// every picker gets it at once.
//
// Sizing lives on the svg itself as an inline style, on purpose: the
// pickers render the logo inside Buttons, and the Button's svg rule
// ([&_svg:not([class*='size-'])]:size-3) crushes any class-sized svg
// child to 12px — that is why the marks were unreadably tiny on Dan's
// phone (letters ~2.75px). An inline width/height beats that class
// rule, so the mark always renders at its real size. The viewBox is
// tight around the letters (36 wide, not 48) so the badge is mostly
// letters, not empty brand-color padding.

const LOGO_VIEWBOX_WIDTH = 36;
const LOGO_VIEWBOX_HEIGHT = 22;
const LOGO_FONT_SIZE = 13;

const GRADER_MARK: Record<Company, { bg: string; fg: string; border?: string }> = {
  PSA: { bg: "#c8102e", fg: "#ffffff" },
  BGS: { bg: "#16233f", fg: "#ffffff", border: "#c9a227" },
  CGC: { bg: "#0b5ed7", fg: "#ffffff" },
  TAG: { bg: "#141414", fg: "#ffffff", border: "#4a4a4a" },
  SGC: { bg: "#14532d", fg: "#ffffff" },
};

export function GraderLogo({
  company,
  className,
  height = 22,
}: {
  company: Company;
  className?: string;
  /** Rendered height in px; width follows the viewBox aspect. Default 22. */
  height?: number;
}) {
  const mark = GRADER_MARK[company];
  const width = (height * LOGO_VIEWBOX_WIDTH) / LOGO_VIEWBOX_HEIGHT;
  return (
    <svg
      viewBox={`0 0 ${LOGO_VIEWBOX_WIDTH} ${LOGO_VIEWBOX_HEIGHT}`}
      role="img"
      aria-label={`${company} logo`}
      className={className}
      style={{ height, width, maxWidth: "100%" }}
      focusable="false"
      aria-hidden={false}
    >
      <rect x="0.5" y="0.5" width="35" height="21" rx="6" fill={mark.bg} stroke={mark.border ?? "none"} strokeWidth="1" />
      <text x="18" y="15.5" textAnchor="middle" fontSize={LOGO_FONT_SIZE} fontWeight="800" letterSpacing="0.25" fill={mark.fg} style={{ fontFamily: "inherit" }}>
        {company}
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Grade wheel
// ---------------------------------------------------------------------------
// An iPhone-style drum picker: drag with a thumb (touch) or mouse, scroll
// with a wheel, or tap a neighbor / use arrow keys. The selected grade is
// large and centered, neighbors fade above and below, and the drum snaps
// to a grade on release. One row tall of visible chrome — far less real
// estate than a wrapping row of fifteen grade chips on a 390px phone.

// 30px rows (Dan Dec 25 ~8:09pm): the 36px drum made the picker
// panel dominate the Desk view. The drum itself is the touch target
// — drag anywhere on the 90px window, scroll, or tap a neighbor — so
// a 30px row still taps comfortably, and the panel sheds 18px.
export const WHEEL_ROW_HEIGHT = 30;

/** Clamp an option index into range. */
export function clampWheelIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(index, 0), count - 1);
}

/**
 * The column is padded by one row top and bottom so the selected row
 * always sits in the middle of the window. The padding row lives
 * INSIDE the translated column, above option 0 — so option i already
 * sits one row below the column top, and the translateY that centers
 * it is just -index rows: offset = -index * ROW_HEIGHT. (An earlier
 * version used (1 - index) * ROW_HEIGHT, double-counting the padding
 * row: the settled wheel then showed the grade ABOVE the selected one
 * in the center band, and dragging a grade into the center snapped to
 * the grade below it — pick 8, land on 7. Dan caught it live, Dec 25.)
 * Invert that to recover the index a free offset corresponds to,
 * snapped to the nearest grade.
 */
export function wheelIndexForOffset(offset: number, count: number): number {
  return clampWheelIndex(Math.round(-offset / WHEEL_ROW_HEIGHT), count);
}

export function wheelOffsetForIndex(index: number): number {
  return -index * WHEEL_ROW_HEIGHT;
}

export function GradeWheel({
  options,
  value,
  onChange,
  label = "Grade",
}: {
  options: readonly string[];
  value: string;
  onChange: (next: string) => void;
  label?: string;
}) {
  const selectedIndex = clampWheelIndex(options.indexOf(value) >= 0 ? options.indexOf(value) : 0, options.length);
  const [dragDelta, setDragDelta] = useState(0);
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startOffset: number; moved: number } | null>(null);
  // How far the pointer moved on the last drag, kept after pointer-up so
  // a drag that ends on a row does not also fire that row's click.
  const lastMovedRef = useRef(0);
  const idPrefix = useId();

  // When the options or the controlled value change from outside (e.g.
  // the grader switches), re-center on the new selection.
  const offset = wheelOffsetForIndex(selectedIndex) + dragDelta;

  const selectIndex = useCallback(
    (next: number) => {
      const clamped = clampWheelIndex(next, options.length);
      if (options[clamped] !== undefined && options[clamped] !== value) onChange(options[clamped]);
    },
    [options, value, onChange],
  );

  function endDrag() {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    setDragDelta(0);
    if (!drag) return;
    lastMovedRef.current = drag.moved;
    selectIndex(wheelIndexForOffset(drag.startOffset + drag.moved, options.length));
  }

  // The wheel event needs a non-passive listener so dragging the drum
  // does not also scroll the page underneath it.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      if (event.deltaY === 0) return;
      selectIndex(selectedIndex + (event.deltaY > 0 ? 1 : -1));
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [selectedIndex, selectIndex]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      selectIndex(selectedIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selectIndex(selectedIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectIndex(options.length - 1);
    }
  }

  return (
    <div
      ref={containerRef}
      role="listbox"
      aria-label={label}
      aria-activedescendant={`${idPrefix}-option-${selectedIndex}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== undefined && event.button !== 0) return;
        (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
        lastMovedRef.current = 0;
        dragRef.current = { startY: event.clientY, startOffset: wheelOffsetForIndex(selectedIndex), moved: 0 };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag) return;
        const moved = event.clientY - drag.startY;
        drag.moved = moved;
        setDragDelta(moved);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="relative h-[90px] w-full max-w-[220px] cursor-grab touch-none overflow-hidden rounded-xl border border-white/15 bg-[#14110e] outline-none select-none focus:border-[#f0d7a4] active:cursor-grabbing"
      style={{ maskImage: "linear-gradient(to bottom, transparent, black 30%, black 70%, transparent)", WebkitMaskImage: "linear-gradient(to bottom, transparent, black 30%, black 70%, transparent)" }}
    >
      {/* Center highlight band — the grade that counts. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-[30px] -translate-y-1/2 border-y border-[#f0d7a4]/40 bg-white/[0.04]" />
      <div
        className={dragging ? undefined : "transition-transform duration-150 ease-out"}
        style={{ transform: `translateY(${offset}px)` }}
      >
        {/* One blank row of padding top and bottom so the first and last
            grades can both sit centered in the window. */}
        <div aria-hidden className="h-[30px]" />
        {options.map((entry, index) => {
          const distance = Math.abs(index - selectedIndex);
          const selected = index === selectedIndex;
          return (
            <button
              key={entry}
              type="button"
              role="option"
              id={`${idPrefix}-option-${index}`}
              aria-selected={selected}
              tabIndex={-1}
              onClick={() => {
                // A drag that ends on a row also fires a click — ignore
                // it unless the pointer barely moved (a real tap).
                if (Math.abs(lastMovedRef.current) > 5) return;
                selectIndex(index);
              }}
              className={`flex h-[30px] w-full items-center justify-center tabular-nums ${selected ? "text-lg font-bold text-[#f3ecdf]" : distance === 1 ? "text-sm text-[#b3a694]" : "text-sm text-[#b3a694]/50"}`}
            >
              {entry}
            </button>
          );
        })}
        <div aria-hidden className="h-[30px]" />
      </div>
    </div>
  );
}
