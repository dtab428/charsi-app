"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { finishLabel } from "@/lib/format";
import { canonicalQueryLine, parseNaturalQuery } from "@/lib/query-parse";
import type { SearchSuggestion } from "@/lib/searchable";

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
 * Variants (same call): the finish the user typed ("reverse holo") is a
 * qualifier like the grade — it shows as a chip in "Heard as", rides on
 * every suggestion row as the variant being picked, and is written back
 * into the canonical line so the pull lands on that printing. Without a
 * finish the pick lands on the card's default print, and the variant is
 * picked later on the pulled Desk item's own printing picker.
 */

type SuggestPayload = {
  suggestions?: SearchSuggestion[];
  parsed?: { chips?: { label: string; kind: string }[] };
};

export function SearchSuggest({
  line,
  disabled = false,
  className,
  onSelect,
  children,
}: {
  line: string;
  disabled?: boolean;
  className?: string;
  onSelect: (line: string) => void;
  children: ReactNode;
}) {
  const parsed = parseNaturalQuery(line);
  const name = parsed.name.trim();
  const show = !disabled && name.length >= 2;
  // Results are keyed by the query they were fetched for, so a stale
  // list never renders for a new line — no state resets in the effect.
  const [result, setResult] = useState<{ q: string; suggestions: SearchSuggestion[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const requestId = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // The line the last pick wrote back. The Desk sets the textarea to it,
  // which re-runs the fetch effect below — without this the dropdown pops
  // back open on the fetch success ~150ms after every tap. Consumed (set
  // back to null) the first time the effect sees it, so typing the same
  // line again later still fetches normally.
  const pickedLineRef = useRef<string | null>(null);
  const suggestions = result?.q === line ? result.suggestions : [];
  const tried = result?.q === line;

  // Tap-outside closes (mobile): blur alone does not reliably fire on
  // touch, so a tap anywhere outside this wrapper closes the dropdown.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  useEffect(() => {
    if (!show) return;
    if (line === pickedLineRef.current) {
      // The line this effect ran for is the one the user just picked:
      // no fetch, and stay closed even if a stale fetch resolved first.
      pickedLineRef.current = null;
      setOpen(false);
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
  }, [line, show]);

  const pick = (suggestion: SearchSuggestion) => {
    const next = canonicalQueryLine(parsed, suggestion.name, suggestion.kind === "card" ? suggestion.number : null);
    pickedLineRef.current = next;
    setOpen(false);
    onSelect(next);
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
      pick(suggestion);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  };

  const visible = open && show;
  return (
    <div
      ref={wrapRef}
      className={`relative ${className ?? ""}`}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      {children}
      {visible ? (
        <div className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-2xl border border-[#241c14]/15 bg-[#efe6d4] text-[#241c14] shadow-[0_18px_45px_rgba(0,0,0,0.35)]">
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
          {suggestions.length === 0 && (loading || !tried) ? (
            <p className="px-3 py-3 text-sm text-[#241c14]/60">Looking through the catalog…</p>
          ) : suggestions.length === 0 ? (
            <p className="px-3 py-3 text-sm text-[#241c14]/70">No catalog match — pull the line as typed and the matcher will do its best.</p>
          ) : (
            <ul role="listbox" aria-label="Catalog matches" className="max-h-[320px] overflow-y-auto py-1">
              {suggestions.map((suggestion, index) => (
                <li key={`${suggestion.kind}:${suggestion.id}`} role="option" aria-selected={index === active}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(suggestion)}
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
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
