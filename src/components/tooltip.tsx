"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Small hover/tap tooltip (Dec 25, 2026 — Dan: keep only the most
 * pertinent information visible on the page; tuck the extra detail
 * into tooltips, one hover/tap away).
 *
 * Desktop: hovering (or keyboard focus) opens it. Mobile: tapping
 * the "?" toggles it open; tapping again, or anywhere else, closes
 * it. The panel sits under the trigger, left-aligned and capped at
 * 80vw, so it can never run off a 390px screen.
 *
 * Mobile rules (Dec 25): tap to open, never hover-only; dismissible
 * by tapping elsewhere; never jumps the layout; never overflows the
 * viewport. The blur-based dismissal alone does not do that on iOS —
 * tapping elsewhere on the page does not move focus off the button —
 * so a tap anywhere outside the tooltip closes it (document
 * pointerdown, the same pattern the Desk drawer uses). Overflow is
 * clamped by measurement, not by hoping the trigger sits far enough
 * left: on open, the panel shifts sideways just enough to stay inside
 * the viewport, and back to unshifted when closed. That one measured
 * clamp is the positioning for every browser — CSS anchor positioning
 * would still need it as the fallback for older Safari, so a second
 * positioning system would only add a behavior to verify, not safety.
 *
 * `trigger` replaces the "?" button with custom trigger content
 * (e.g. a channel name): the trigger is then the thing the tooltip
 * explains, and the extra detail (channel id, what it is read for)
 * stays one tap away instead of cluttering the card.
 */
export function Tooltip({ label, children, trigger }: { label: string; children: ReactNode; trigger?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const panelRef = useRef<HTMLSpanElement | null>(null);
  const [shift, setShift] = useState(0);
  // Mirrors shift for the resize handler below: the handler closes over
  // the shift from when the panel opened, so the ref is what keeps the
  // unshifted position honest across resizes.
  const shiftRef = useRef(0);
  const applyShift = useCallback((next: number) => {
    if (shiftRef.current === next) return;
    shiftRef.current = next;
    setShift(next);
  }, []);

  // Tapping anywhere outside closes (mobile): blur alone does not
  // reliably fire on touch, so a tap on the page background must
  // dismiss the panel explicitly.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open ]);

  // Keep the panel inside the viewport: measure it once it opens and
  // shift it sideways only as far as it would otherwise overflow.
  // No shift when it already fits — the panel never moves for the
  // common case, so nothing on the page jumps. Re-measured on resize,
  // so rotating the phone with a tooltip open cannot strand it
  // off-screen.
  useLayoutEffect(() => {
    if (!open) {
      applyShift(0);
      return;
    }
    const update = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      // The rect already includes the current shift, so measure
      // against the unshifted position to avoid drifting on resize.
      applyShift(
        clampTooltipShift({
          left: rect.left - shiftRef.current,
          width: rect.width,
          viewportWidth: window.innerWidth,
        }),
      );
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, applyShift]);

  return (
    <span
      ref={wrapRef}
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
        className={
          trigger
            ? "inline underline decoration-dotted underline-offset-2 hover:text-[#ecd0ab]"
            : "inline-flex h-5 w-5 items-center justify-center rounded-full border border-white/25 text-[11px] font-medium text-[#b3a694] hover:border-[#d4a574] hover:text-[#ecd0ab]"
        }
      >
        {trigger ?? "?"}
      </button>
      {open ? (
        <span
          ref={panelRef}
          role="tooltip"
          style={shift !== 0 ? { transform: `translateX(${shift}px)` } : undefined}
          className="absolute left-0 top-full z-20 mt-1.5 w-[260px] max-w-[80vw] rounded-lg border border-white/15 bg-[#262019] px-3 py-2 text-left text-xs leading-relaxed text-[#f3ecdf] shadow-lg"
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}

/**
 * How far a tooltip panel must shift sideways (px) to stay inside the
 * viewport: negative when it would run off the right edge, positive
 * when it would run off the left, zero when it already fits. The panel
 * is capped at 80vw, so the shift is bounded by its own width — it
 * slides, it never jumps the layout around it.
 */
export function clampTooltipShift(args: { left: number; width: number; viewportWidth: number; margin?: number }): number {
  const margin = args.margin ?? 8;
  const rightOverflow = args.left + args.width - (args.viewportWidth - margin);
  if (rightOverflow > 0) return -rightOverflow;
  const leftOverflow = margin - args.left;
  if (leftOverflow > 0) return leftOverflow;
  return 0;
}
