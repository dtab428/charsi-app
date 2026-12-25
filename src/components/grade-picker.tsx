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

const GRADER_MARK: Record<Company, { bg: string; fg: string; border?: string }> = {
  PSA: { bg: "#c8102e", fg: "#ffffff" },
  BGS: { bg: "#16233f", fg: "#ffffff", border: "#c9a227" },
  CGC: { bg: "#0b5ed7", fg: "#ffffff" },
  TAG: { bg: "#141414", fg: "#ffffff", border: "#4a4a4a" },
  SGC: { bg: "#14532d", fg: "#ffffff" },
};

export function GraderLogo({ company, className }: { company: Company; className?: string }) {
  const mark = GRADER_MARK[company];
  return (
    <svg viewBox="0 0 48 22" role="img" aria-label={`${company} logo`} className={className} focusable="false" aria-hidden={false}>
      <rect x="0.5" y="0.5" width="47" height="21" rx="6" fill={mark.bg} stroke={mark.border ?? "none"} strokeWidth="1" />
      <text x="24" y="15.5" textAnchor="middle" fontSize="11" fontWeight="800" letterSpacing="0.5" fill={mark.fg} style={{ fontFamily: "inherit" }}>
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

export const WHEEL_ROW_HEIGHT = 36;

/** Clamp an option index into range. */
export function clampWheelIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(index, 0), count - 1);
}

/**
 * The column is padded by one row top and bottom so the selected row
 * always sits in the middle of the window: translateY for a settled
 * index is (1 - index) * ROW_HEIGHT. Invert that to recover the index
 * a free offset corresponds to, snapped to the nearest grade.
 */
export function wheelIndexForOffset(offset: number, count: number): number {
  return clampWheelIndex(Math.round(1 - offset / WHEEL_ROW_HEIGHT), count);
}

export function wheelOffsetForIndex(index: number): number {
  return (1 - index) * WHEEL_ROW_HEIGHT;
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
      className="relative h-[108px] w-full max-w-[220px] cursor-grab touch-none overflow-hidden rounded-xl border border-white/15 bg-[#14110e] outline-none select-none focus:border-[#f0d7a4] active:cursor-grabbing"
      style={{ maskImage: "linear-gradient(to bottom, transparent, black 28%, black 72%, transparent)", WebkitMaskImage: "linear-gradient(to bottom, transparent, black 28%, black 72%, transparent)" }}
    >
      {/* Center highlight band — the grade that counts. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-9 -translate-y-1/2 border-y border-[#f0d7a4]/40 bg-white/[0.04]" />
      <div
        className={dragging ? undefined : "transition-transform duration-150 ease-out"}
        style={{ transform: `translateY(${offset}px)` }}
      >
        {/* One blank row of padding top and bottom so the first and last
            grades can both sit centered in the window. */}
        <div aria-hidden className="h-9" />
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
              className={`flex h-9 w-full items-center justify-center tabular-nums ${selected ? "text-lg font-bold text-[#f3ecdf]" : distance === 1 ? "text-sm text-[#b3a694]" : "text-sm text-[#b3a694]/50"}`}
            >
              {entry}
            </button>
          );
        })}
        <div aria-hidden className="h-9" />
      </div>
    </div>
  );
}
