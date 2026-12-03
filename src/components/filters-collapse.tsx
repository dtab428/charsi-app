"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";

const DESKTOP_QUERY = "(min-width: 1024px)";

/**
 * Collapsible wrapper for the marketplace filters. On phones the filters start
 * hidden behind a toggle so the listings come first; on desktop (lg and up)
 * they are always shown and the toggle is inert.
 *
 * The viewport width is an external store, not effect-synced state: the
 * server snapshot (open) matches the first render, so there is no hydration
 * mismatch, and the subscription keeps it in step when the window crosses
 * the breakpoint. A tap overrides the viewport default until the next tap.
 */
function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  return window.matchMedia(DESKTOP_QUERY).matches;
}

function getServerSnapshot(): boolean {
  return true;
}

export function FiltersCollapse({ activeCount, children }: { activeCount: number; children: ReactNode }) {
  const wide = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? wide;
  return (
    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <button type="button" onClick={() => setToggled((value) => !(value ?? wide))} aria-expanded={open} className="flex w-full items-center justify-between text-sm font-medium text-[#f3ecdf] lg:pointer-events-none">
        <span className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
          Filters{activeCount > 0 ? ` (${activeCount})` : ""}
        </span>
        <span className="text-xs text-[#b3a694] lg:hidden">{open ? "Hide" : "Show"}</span>
      </button>
      <div className={open ? "mt-4" : "hidden lg:mt-4 lg:block"}>{children}</div>
    </div>
  );
}
