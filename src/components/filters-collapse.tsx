"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Collapsible wrapper for the marketplace filters. On phones the filters start
 * hidden behind a toggle so the listings come first; on desktop (lg and up)
 * they are always shown and the toggle is inert.
 */
export function FiltersCollapse({ activeCount, children }: { activeCount: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    setOpen(window.matchMedia("(min-width: 1024px)").matches);
  }, []);
  return (
    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex w-full items-center justify-between text-sm font-medium text-[#f3ecdf] lg:pointer-events-none">
        <span className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
          Filters{activeCount > 0 ? ` (${activeCount})` : ""}
        </span>
        <span className="text-xs text-[#b3a694] lg:hidden">{open ? "Hide" : "Show"}</span>
      </button>
      <div className={open ? "mt-4" : "hidden lg:mt-4 lg:block"}>{children}</div>
    </div>
  );
}
