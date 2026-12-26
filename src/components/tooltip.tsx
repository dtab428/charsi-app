"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * Small hover/tap tooltip (Dec 25, 2026 — Dan: keep only the most
 * pertinent information visible on the page; tuck the extra detail
 * into tooltips, one hover/tap away).
 *
 * Mobile-first, and the shared implementation for every "?" on the
 * site (sales panel, reputation chips, server settings, collection,
 * Desk matched lines, channel names) — one fix here fixes all of
 * them. The popover is `position: fixed` and anchored to its
 * trigger with CSS anchor positioning (see .charsi-tooltip-pop in
 * globals.css): its left edge is clamped with max()/min() so it can
 * never run off either viewport edge, and it flips above the
 * trigger when there is no room below. Browsers without anchor
 * support get a bottom-sheet fallback: same content, always inside
 * the viewport, never clipped. No JS positioning, no library — per
 * Dan's steer, anchor positioning with a safe fallback, not a
 * measured JS clamp.
 *
 * Opening: hover (mouse only) or tap/click toggles it; keyboard
 * users toggle it with Enter/Space. Closing: tap anywhere else,
 * Escape, or moving focus away. Fixed positioning means opening
 * never moves the layout. Tap is deterministic on purpose: the
 * hover opener is gated to mouse pointers, so a touch tap can only
 * hit the click toggle — no focus-then-click race that closes the
 * tooltip the moment it opens.
 *
 * `trigger` replaces the "?" button with custom trigger content
 * (e.g. a channel name): the trigger is then the thing the tooltip
 * explains, and the extra detail (channel id, what it is read for)
 * stays one tap away instead of cluttering the card. The button
 * keeps the anchor-name class in both variants — it is the anchor.
 */
export function Tooltip({
  label,
  children,
  trigger,
  defaultOpen = false,
}: {
  label: string;
  children: ReactNode;
  /** Custom trigger content instead of the "?" button. */
  trigger?: ReactNode;
  /** Test/SSR aid: render open on first paint. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const wrapRef = useRef<HTMLSpanElement>(null);
  // Unique anchor name per instance — anchor-name must not collide
  // with any other tooltip on the page.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const anchorName = `--tip-${uid}`;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open ]);

  return (
    <span
      ref={wrapRef}
      className="relative inline-block align-middle"
      style={{ "--charsi-tip-name": anchorName } as CSSProperties}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onBlur={() => setOpen(false)}
        className={
          trigger
            ? "charsi-tooltip-trigger inline underline decoration-dotted underline-offset-2 hover:text-[#ecd0ab]"
            : "charsi-tooltip-trigger inline-flex h-5 w-5 items-center justify-center rounded-full border border-white/25 text-[11px] font-medium text-[#b3a694] hover:border-[#d4a574] hover:text-[#ecd0ab]"
        }
      >
        {trigger ?? "?"}
      </button>
      {open ? (
        <span
          role="tooltip"
          className="charsi-tooltip-pop rounded-lg border border-white/15 bg-[#262019] px-3 py-2 text-left text-xs normal-case leading-relaxed tracking-normal text-[#f3ecdf] shadow-lg"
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
 * when it would run off the left, zero when it already fits. Kept
 * from the Desk slice (Dec 25) as the pure form of the overflow
 * guarantee — the live component enforces the same bound
 * declaratively with the max()/min() clamp in .charsi-tooltip-pop,
 * so this helper is the tested statement of the rule, not a second
 * positioning system.
 */
export function clampTooltipShift(args: { left: number; width: number; viewportWidth: number; margin?: number }): number {
  const margin = args.margin ?? 8;
  const rightOverflow = args.left + args.width - (args.viewportWidth - margin);
  if (rightOverflow > 0) return -rightOverflow;
  const leftOverflow = margin - args.left;
  if (leftOverflow > 0) return leftOverflow;
  return 0;
}
