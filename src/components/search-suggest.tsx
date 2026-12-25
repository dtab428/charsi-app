"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { finishLabel, type Finish } from "@/lib/format";
import type { LineFinish } from "@/lib/parse";
import { finishesForCard } from "@/lib/prints";
import { canonicalQueryLine, parseNaturalQuery } from "@/lib/query-parse";
import type { SearchSuggestion } from "@/lib/searchable";
import type { PriceQuote } from "@/lib/types";

/** What a pick hands the Desk for the match gutter: the exact card,
    its picture, and the finish that was chosen (null when the pick
    carries no finish — that line is "needs a variant", never matched). */
export type SearchPick = {
  cardId: string;
  image: string | null;
  name: string;
  number: string;
  finish: LineFinish | null;
};

/**
 * Where the dropdown anchors (Dec 25, Dan on phone): it sits just
 * below the CARET line, not below the whole box — the old `top-full`
 * anchor left it stranded far from the line the user was typing on
 * once lines were deleted above it. The Desk measures each line's
 * real visual height (lines wrap now) and passes the computed top;
 * these helpers are the pure math, so the re-anchor is testable
 * without a browser.
 */
export function caretLineTopPx(lineHeights: number[], lineIndex: number): number {
  let top = 0;
  for (let i = 0; i < lineIndex && i < lineHeights.length; i += 1) top += lineHeights[i] ?? 0;
  return top;
}

/** Dropdown top, in px from the wrapper's top: below the caret line, minus how far the box scrolled. */
export function dropdownAnchorTopPx(args: { lineTop: number; lineHeight: number; scrollTop: number; gap?: number }): number {
  return args.lineTop - args.scrollTop + args.lineHeight + (args.gap ?? 8);
}

/**
 * Desk search autocomplete (Dec 25, 2026): wraps the Desk list box.
 * As the user types the line under the caret, a dropdown of catalog
 * matches appears — tap one (or arrow down + Enter) instead of
 * finishing the query. The match is to the base card; grade and
 * condition are parsed out of the line and shown as chips, so the
 * user sees what was understood. Tapping writes the canonical line
 * back (grade + exact name + number + condition) so the pull lands
 * on the picked print. Not tapping keeps the free-typing path: the
 * line pulls exactly as typed.
 *
 * Mobile: rows are real buttons, at least 44px tall. Desktop:
 * ArrowUp / ArrowDown move, Enter picks, Escape closes.
 *
 * Closing (Dec 25, 2026, Dan on a voice call): the dropdown must close
 * when a suggestion is picked and stay closed — the Desk writes the
 * picked line back, which re-runs the fetch effect, and the old code
 * re-opened on the fetch success ~150ms after every tap, so the window
 * "still persisted" and took many taps to dismiss. A pick now marks its
 * line as picked and the effect skips the fetch for that line entirely.
 * A tap anywhere outside the wrapper also closes it (document
 * pointerdown — blur alone is unreliable on touch).
 *
 * Opening (same call, third bug): the dropdown must NOT open on page
 * load. The Desk restores the saved list into the box on mount, so the
 * first line already has a name and the old effect fetched and opened
 * with no focus and no typing at all. It now opens only while the box
 * has focus AND the user has typed since focusing — a restored list,
 * a shared link, or "Use a messy sample" all leave it closed until
 * the user actually types on a line.
 *
 * Variants (same call): the finish the user typed ("reverse holo") is a
 * qualifier like the grade — it shows as a chip in "Heard as", rides on
 * every suggestion row as the variant being picked, and is written back
 * into the canonical line so the pull lands on that printing. Without a
 * finish the pick lands on the card's default print, and the variant is
 * picked later on the pulled Desk item's own printing picker.
 *
 * Variant up top (Dec 25, ~2:19pm, Dan's steer): when the user is
 * making a card selection (not pasting fuzzy text), the printing is
 * chosen right here, at the moment of selection. Tapping a card row
 * with no typed finish asks the price feed what printings that card
 * actually has: one finish picks straight through with it, several
 * finishes expand the row into pills (Non-holo / Reverse holo / Holo,
 * Dan's order), and a failed feed leaves the pick finish-less — the
 * line then shows as "needs a variant" in the gutter and the Board
 * asks for the printing after the pull. Nothing is ever silently
 * defaulted: a matched line is an exact card AND an exact finish.
 *
 * Follow-ups (Dec 25, ~2:45pm, Dan on his phone, 390px):
 * - The dropdown anchors to the CARET line (anchorTopPx, from the
 *   Desk's measured line heights), not the bottom of the box — after
 *   deleting lines it used to sit far below where the user was
 *   typing. The anchor glides (top transitions) instead of jumping.
 * - A tap applies AT ONCE: the line is written back immediately with
 *   the card picked, and the printings resolve after — the old code
 *   waited on the /api/prices round-trip before writing anything,
 *   so the tap felt dead for about a second.
 * - While a new fetch is in flight the previous results stay visible
 *   (dimmed, with a shimmer "Updating matches…") instead of the list
 *   blanking to a loading line and back — that swap was the jumpiness.
 * - Refocus re-opens: tapping away from an unmatched line and back
 *   re-runs the match, so the drawer always comes back.
 * - Loading is always visible: shimmer text + a small spinner while
 *   suggestions or printings load, never a still screen.
 * - No jumping, ever: re-anchoring glides, content swaps dim and
 *   fade, the chips row expands smoothly. Animations inform; they
 *   never shove content around.
 */

type SuggestPayload = {
  suggestions?: SearchSuggestion[];
  parsed?: { chips?: { label: string; kind: string }[] };
};

export function SearchSuggest({
  line,
  disabled = false,
  className,
  anchorTopPx = null,
  onSelect,
  children,
}: {
  line: string;
  disabled?: boolean;
  className?: string;
  /**
   * Dropdown top in px from the wrapper's top, from the Desk's
   * measured caret-line position. When null the dropdown falls back
   * to sitting below the whole box (top-full) — the old anchor.
   */
  anchorTopPx?: number | null;
  onSelect: (line: string, pick?: SearchPick) => void;
  children: ReactNode;
}) {
  const parsed = parseNaturalQuery(line);
  const name = parsed.name.trim();
  const show = !disabled && name.length >= 2;
  // Results are keyed by the query they were fetched for, so a stale
  // fetch never overwrites a newer one — but the previous list stays
  // visible (dimmed) while the next fetch is in flight, instead of
  // blanking to a loading line and back. The dim + shimmer says the
  // list is updating; the swap itself never opens or closes anything.
  const [result, setResult] = useState<{ q: string; suggestions: SearchSuggestion[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const requestId = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Focus + typing gate (Dec 25, third bug): the dropdown opens only
  // while the box has focus AND the user has typed since focusing.
  // A restored list, a shared link, or "Use a messy sample" all set
  // the text programmatically — no focus, no input event — so the
  // dropdown stays closed on load until the user actually types.
  const [focused, setFocused] = useState(false);
  const typedSinceFocusRef = useRef(false);
  // The line the last pick wrote back. The Desk sets the textarea to it,
  // which re-runs the fetch effect below — without this the dropdown pops
  // back open on the fetch success ~150ms after every tap. Consumed (set
  // back to null) the first time the effect sees it, so typing the same
  // line again later still fetches normally.
  const pickedLineRef = useRef<string | null>(null);
  // The same line, kept after consumption: refocus on a line that was
  // already picked must NOT re-open the drawer, while refocus on a
  // line that never got a pick MUST (Dec 25, Dan on phone). Cleared
  // when the line changes away from it.
  const lastPickedLineRef = useRef<string | null>(null);
  // The row expanded for a finish choice, and the feed's finishes per
  // card id (cached — expanding the same card twice never refetches).
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const expandedRef = useRef<string | null>(null);
  const [finishes, setFinishes] = useState<Record<string, { state: "loading" | "ready" | "failed"; finishes: Finish[] }>>({});
  // The card whose finishes are loading after an immediate bare pick
  // (see choose): the pick already landed on the line, the printing
  // is still resolving. The ref is the guard the fetch completion
  // checks — if the user picked another card or tapped away meanwhile,
  // a late finish must never rewrite the line.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const suggestions = result?.suggestions ?? [];
  const stale = result != null && result.q !== line;
  const tried = result != null;

  // Tap-outside closes (mobile): blur alone does not reliably fire on
  // touch, so a tap anywhere outside this wrapper closes the dropdown.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
        setPendingId(null);
        pendingRef.current = null;
        setExpandedId(null);
        expandedRef.current = null;
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  useEffect(() => {
    if (line !== lastPickedLineRef.current) lastPickedLineRef.current = null;
    if (!show) return;
    // No focus or no typing since focus: a restored/shared/sample list
    // must not pop the dropdown open on load.
    if (!focused || !typedSinceFocusRef.current) return;
    if (line === pickedLineRef.current) {
      // The line this effect ran for is the one the user just picked:
      // no fetch, and stay closed even if a stale fetch resolved first
      // — unless a finish is still resolving for that pick, in which
      // case the dropdown stays open on the pending row.
      pickedLineRef.current = null;
      if (pendingRef.current === null) setOpen(false);
      return;
    }
    const id = requestId.current + 1;
    requestId.current = id;
    const timer = window.setTimeout(() => {
      setLoading(true);
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      void fetch(`/api/suggest?q=${encodeURIComponent(line)}`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) return;
          const payload = (await response.json()) as SuggestPayload;
          if (requestId.current !== id) return;
          // A pick landed while this fetch was out — the user already
          // chose; never re-open on a stale result.
          if (pickedLineRef.current !== null) return;
          setResult({ q: line, suggestions: payload.suggestions ?? [] });
          setOpen(true);
          setActive(-1);
        })
        .catch(() => {
          // A failed suggestion fetch never blocks typing — the line
          // still pulls as typed.
        })
        .finally(() => {
          if (requestId.current === id) setLoading(false);
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [line, show, focused]);

  const pick = (suggestion: SearchSuggestion, finish?: LineFinish | null, keepOpen = false) => {
    // A finish passed in wins; otherwise the finish the user typed rides
    // along. An explicit null means "no finish" — the line is picked
    // bare and shows as needs-a-variant, never silently matched.
    const chosenFinish = finish === undefined ? parsed.finish : finish;
    const lineParsed = chosenFinish === parsed.finish ? parsed : { ...parsed, finish: chosenFinish, stampRead: false };
    const next = canonicalQueryLine(lineParsed, suggestion.name, suggestion.kind === "card" ? suggestion.number : null);
    pickedLineRef.current = next;
    lastPickedLineRef.current = next;
    if (!keepOpen) {
      setOpen(false);
      setPendingId(null);
      pendingRef.current = null;
      setExpandedId(null);
      expandedRef.current = null;
    }
    onSelect(
      next,
      suggestion.kind === "card"
        ? { cardId: suggestion.id, image: suggestion.image, name: suggestion.name, number: suggestion.number, finish: chosenFinish }
        : undefined,
    );
  };

  // What a row tap does with the card's finishes: one finish picks
  // straight through with it; several expand the row into pills; none
  // (or a failed feed) picks the card bare.
  const applyFinishes = (suggestion: SearchSuggestion, found: Finish[]) => {
    if (found.length === 0) {
      pick(suggestion, null);
      return;
    }
    if (found.length === 1) {
      pick(suggestion, found[0] ?? null);
      return;
    }
    // Several: the pills are the pick — the row stays expanded.
  };

  const choose = (suggestion: SearchSuggestion) => {
    if (suggestion.kind !== "card") {
      pick(suggestion);
      return;
    }
    // The finish is already decided — one tap picks.
    if (parsed.finish) {
      pick(suggestion);
      return;
    }
    const cached = finishes[suggestion.id];
    if (cached?.state === "ready") {
      applyFinishes(suggestion, cached.finishes);
      return;
    }
    if (cached?.state === "failed") {
      pick(suggestion, null);
      return;
    }
    if (cached?.state === "loading") return;
    // No cached finishes: the pick lands on the line AT ONCE — the
    // user sees the match immediately — and the printings resolve
    // after. Waiting on the /api/prices round-trip before writing
    // anything back made the tap feel dead for about a second (Dec 25,
    // Dan on phone). The bare pick shows as needs-a-variant in the
    // gutter until the finish lands; nothing is silently defaulted.
    pick(suggestion, null, true);
    setPendingId(suggestion.id);
    pendingRef.current = suggestion.id;
    setExpandedId(suggestion.id);
    expandedRef.current = suggestion.id;
    setFinishes((current) => ({ ...current, [suggestion.id]: { state: "loading", finishes: [] } }));
    void fetch("/api/prices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [suggestion.id] }),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("prices failed");
        const payload = (await response.json()) as { quotes?: Record<string, PriceQuote | null> };
        const found = finishesForCard(payload.quotes?.[suggestion.id]?.variants ?? []);
        setFinishes((current) => ({ ...current, [suggestion.id]: { state: "ready", finishes: found } }));
        // Only act on it if this pick is still the pending one — the
        // user may have picked another card, or tapped away, while it
        // loaded. A late finish must never rewrite the line.
        if (pendingRef.current !== suggestion.id) return;
        applyFinishes(suggestion, found);
      })
      .catch(() => {
        setFinishes((current) => ({ ...current, [suggestion.id]: { state: "failed", finishes: [] } }));
        if (pendingRef.current !== suggestion.id) return;
        // The bare pick already landed; the line stays finish-less
        // (needs a variant) and the Board asks after the pull.
        setPendingId(null);
        pendingRef.current = null;
        setExpandedId(null);
        expandedRef.current = null;
        setOpen(false);
      });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(suggestions.length - 1, current + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(-1, current - 1));
    } else if (event.key === "Enter" && active >= 0) {
      const suggestion = suggestions[active];
      if (!suggestion) return;
      event.preventDefault();
      choose(suggestion);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      setPendingId(null);
      pendingRef.current = null;
      setExpandedId(null);
      expandedRef.current = null;
    }
  };

  const visible = open && show;
  return (
    <div
      ref={wrapRef}
      className={`relative ${className ?? ""}`}
      onKeyDown={onKeyDown}
      onFocus={() => {
        setFocused(true);
        // Refocus on a line that never got a pick re-opens the drawer,
        // so the match can still be made (Dec 25, Dan on phone: tap
        // away by mistake, come back, the drawer must come back). A
        // line that was already picked stays closed — the match is
        // made; the user edits it to re-match.
        if (line !== lastPickedLineRef.current) typedSinceFocusRef.current = true;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setFocused(false);
          setPendingId(null);
          pendingRef.current = null;
          setExpandedId(null);
          expandedRef.current = null;
        }
      }}
    >
      {children}
      {visible ? (
        <div
          className={`absolute inset-x-0 z-30 overflow-hidden rounded-2xl border border-[#241c14]/15 bg-[#efe6d4] text-[#241c14] shadow-[0_18px_45px_rgba(0,0,0,0.35)] ${anchorTopPx == null ? "top-full mt-2" : "transition-[top] duration-150 ease-out"}`}
          style={anchorTopPx != null ? { top: anchorTopPx } : undefined}
        >
          <div
            className={`grid transition-[grid-template-rows] duration-150 ease-out ${parsed.chips.length > 0 ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
          >
            <div className="overflow-hidden">
              {parsed.chips.length > 0 ? (
                <p className="flex flex-wrap items-center gap-1.5 border-b border-[#241c14]/10 px-3 py-2 text-xs text-[#241c14]/70">
                  <span>Heard as:</span>
                  {parsed.chips.map((chip) => (
                    <span key={chip.label} className="rounded-full bg-[#241c14] px-2 py-0.5 text-[11px] font-semibold text-[#efe6d4]">
                      {chip.label}
                    </span>
                  ))}
                </p>
              ) : null}
            </div>
          </div>
          {suggestions.length === 0 && (loading || !tried) ? (
            <p className="px-3 py-3 text-sm text-[#241c14]/60">
              <span className="charsi-shimmer-text">Looking through the catalog…</span>
            </p>
          ) : suggestions.length === 0 ? (
            <p className="px-3 py-3 text-sm text-[#241c14]/70">No catalog match — pull the line as typed and the matcher will do its best.</p>
          ) : (
            <>
              {loading || stale ? (
                <p className="flex items-center gap-2 px-3 pt-2 text-xs text-[#241c14]/60">
                  <span className="charsi-spinner" aria-hidden="true" />
                  <span className="charsi-shimmer-text">Updating matches…</span>
                </p>
              ) : null}
              <ul
                role="listbox"
                aria-label="Catalog matches"
                aria-busy={loading || stale}
                className={`max-h-[320px] overflow-y-auto py-1 transition-opacity duration-150 ${loading || stale ? "opacity-60" : ""}`}
              >
              {suggestions.map((suggestion, index) => (
                <li key={`${suggestion.kind}:${suggestion.id}`} role="option" aria-selected={index === active}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(suggestion)}
                    onMouseEnter={() => setActive(index)}
                    className={`flex min-h-[44px] w-full items-center gap-3 px-3 py-2 text-left ${index === active ? "bg-[#241c14]/10" : ""}`}
                  >
                    {suggestion.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={suggestion.image} alt="" className="h-11 w-8 shrink-0 rounded-sm object-cover" loading="lazy" />
                    ) : (
                      <span className="flex h-11 w-8 shrink-0 items-center justify-center rounded-sm bg-[#241c14]/10 text-sm font-semibold">
                        {suggestion.name[0] ?? "?"}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">
                        {suggestion.name}
                        {suggestion.kind === "sealed" ? <span className="ml-2 rounded-full bg-[#241c14]/10 px-2 py-0.5 text-[10px] font-semibold">Sealed</span> : null}
                      </span>
                      <span className="block truncate text-xs text-[#241c14]/60">
                        {suggestion.setName}
                        {suggestion.number ? ` · ${suggestion.printedTotal ? `${suggestion.number}/${suggestion.printedTotal}` : suggestion.number}` : ""}
                        {parsed.finish && suggestion.kind === "card" ? ` · ${finishLabel(parsed.finish)}` : ""}
                      </span>
                      {suggestion.aliasMatched ? <span className="block truncate text-xs text-[#241c14]/60">Also known as {suggestion.aliasMatched}</span> : null}
                    </span>
                  </button>
                  {expandedId === suggestion.id && suggestion.kind === "card" ? (
                    <div className="border-t border-[#241c14]/10 px-3 py-2" aria-busy={pendingId === suggestion.id}>
                      {finishes[suggestion.id]?.state === "loading" ? (
                        <p className="flex items-center gap-2 text-xs text-[#241c14]/60">
                          <span className="charsi-spinner" aria-hidden="true" />
                          <span className="charsi-shimmer-text">Checking printings…</span>
                        </p>
                      ) : (
                        <>
                          <p className="text-xs font-semibold text-[#241c14]/70">Pick the printing:</p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {(finishes[suggestion.id]?.finishes ?? []).map((finish) => (
                              <button
                                key={finish}
                                type="button"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => pick(suggestion, finish)}
                                className="min-h-[44px] rounded-full border border-[#241c14]/25 px-3 text-xs font-semibold hover:bg-[#241c14]/10"
                              >
                                {finishLabel(finish)}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => pick(suggestion, null)}
                            className="mt-1.5 text-xs text-[#241c14]/60 underline decoration-[#241c14]/30 underline-offset-2"
                          >
                            Pick the card without a finish yet
                          </button>
                        </>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
