"use client";

import { useState, type ReactNode } from "react";

/**
 * Small hover/tap tooltip (Dec 25, 2026 — Dan: keep only the most
 * pertinent information visible on the page; tuck the extra detail
 * into tooltips, one hover/tap away).
 *
 * Desktop: hovering (or keyboard focus) opens it. Mobile: tapping
 * the "?" toggles it open; tapping again, or anywhere else, closes
 * it (blur). The panel sits under the trigger, left-aligned and
 * capped at 80vw, so it can never run off a 390px screen.
 */
export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="relative inline-block align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-white/25 text-[11px] font-medium text-[#b3a694] hover:border-[#d4a574] hover:text-[#ecd0ab]"
      >
        ?
      </button>
      {open ? (
        <span
          role="tooltip"
          className="absolute left-0 top-full z-20 mt-1.5 w-[260px] max-w-[80vw] rounded-lg border border-white/15 bg-[#262019] px-3 py-2 text-left text-xs leading-relaxed text-[#f3ecdf] shadow-lg"
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}
