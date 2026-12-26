"use client";

import { useState, type RefObject } from "react";
import type { DeskItem } from "@/components/board";
import type { SearchPick } from "@/components/search-suggest";
import { mergePrintings, printingFamily, resolveActive } from "@/lib/facts";
import { finishLabel } from "@/lib/format";
import type { PriceQuote } from "@/lib/types";

/**
 * The match gutter (Dec 25, 2026, Dan on a voice call): one slot per
 * line of the Desk list box, sitting next to the textarea so the user
 * can tell at a glance which lines are matched and which are not.
 *
 * A line is MATCHED only when it resolves to an exact card AND an
 * exact variant/printing — never an approximate match, never a bare
 * card name silently defaulted to a print. Anything short of that is
 * visibly not matched, so the user can fix it before the pull feeds
 * listings, prices, and comps downstream.
 *
 * States, per line:
 * - matched: exact card + exact finish — the card's thumbnail.
 * - needs-variant: the card is known but the printing isn't settled
 *   (a bare pick, an ambiguous pull, quotes still loading) — the
 *   thumbnail dimmed with an amber dot.
 * - unmatched: no card at all — an empty dashed box.
 *
 * The gutter is a visual aid, not the source of truth: the pull and
 * its resolver decide what a line is. Picks are keyed by line index,
 * the same slot key the Desk itself uses for pulled items, and a pick
 * only counts while its line still names that card's number.
 */

// The textarea is text-base leading-relaxed: 16px * 1.625 = 26px per
// visual row. A logical line used to be exactly one visual row (the
// textarea was whitespace-nowrap), so slot N sat exactly on line N.
// The textarea wraps now (Dec 25, Dan on phone: a long line ran off
// the edge as one unwrapped string), so a logical line can span
// several visual rows — the Desk measures each line's real height
// (a hidden mirror of the textarea) and passes it in as lineHeights,
// and each slot takes its line's measured height instead of a fixed
// 26px. Without a measurement yet, 26px is the one-row fallback.
export const GUTTER_LINE_HEIGHT_PX = 26;

export type LineMatchState = "matched" | "needs-variant" | "unmatched";

export type LineMatch = {
  state: LineMatchState;
  image: string | null;
  name: string;
  finish: string | null;
};

/** Picks the dropdown recorded, keyed by line index at pick time. */
export type LinePick = SearchPick;

/** A pulled DeskItem's verdict, from the same resolveActive the Board uses. */
function pulledMatch(item: DeskItem, quotes: Record<string, PriceQuote | null | undefined>): LineMatch | null {
  const card = item.card;
  if (!card) return null;
  if (item.status === "unmatched") return null;
  const family = printingFamily(card, item.alternatives);
  const variants = mergePrintings(
    family.map((member) => ({
      cardId: member.id,
      variants: quotes[member.id]?.variants ?? [],
    })),
  );
  const active = resolveActive({
    finish: item.finish,
    modifiers: item.modifiers,
    variants,
    pickedKey: item.picked,
    pickedCardId: card.id,
    loaded: family.every((member) => quotes[member.id] !== undefined),
  });
  if (active.key && !active.needsPick) {
    return { state: "matched", image: card.small || null, name: card.name, finish: item.finish ? finishLabel(item.finish) : null };
  }
  return { state: "needs-variant", image: card.small || null, name: card.name, finish: item.finish ? finishLabel(item.finish) : null };
}

/**
 * One match state per line of the list box. Pulled items win where a
 * line still reads exactly as pulled (item.raw); otherwise a dropdown
 * pick recorded for that line index counts while the line still names
 * the picked card's number. Everything else is unmatched.
 *
 * A newline must only split lines, never clear matched state (Dec 25,
 * Dan on his phone: pressing Enter on the top line unmatched every
 * line below). Picks and pulled items are recorded by line INDEX, so
 * inserting a line above shifts every index below by one and the old
 * slot lookup aligns each pick with the wrong line. The match is
 * therefore by CONTENT first, position second: an exact slot hit wins,
 * but a pick or pulled item whose line moved still attaches to the
 * line that still reads as it did — each consumed once per render, so
 * two identical lines share one pick between them instead of both
 * claiming it.
 */
export function lineMatchStates(
  lines: string[],
  picks: Record<number, LinePick>,
  items: DeskItem[],
  quotes: Record<string, PriceQuote | null | undefined>,
): LineMatch[] {
  const usedItems = new Set<DeskItem>();
  const usedPickSlots = new Set<number>();
  const pickEntries = Object.entries(picks).map(([slot, pick]) => [Number(slot), pick] as const);
  return lines.map((line, index) => {
    const pulled =
      items.find((item) => !usedItems.has(item) && item.slot === index && item.raw === line) ??
      items.find((item) => !usedItems.has(item) && item.raw === line);
    if (pulled) {
      const verdict = pulledMatch(pulled, quotes);
      if (verdict) {
        usedItems.add(pulled);
        return verdict;
      }
    }
    // The pick recorded for this slot first (the common case), then any
    // still-unused pick whose line moved here — a newline above shifts
    // every slot below by one, and the match must follow the content.
    const pickEntry =
      pickEntries.find(
        ([slot, candidate]) => slot === index && !usedPickSlots.has(slot) && pickStillApplies(line, candidate),
      ) ??
      pickEntries.find(
        ([slot, candidate]) => !usedPickSlots.has(slot) && pickStillApplies(line, candidate),
      );
    if (pickEntry) {
      const [, pick] = pickEntry;
      usedPickSlots.add(pickEntry[0]);
      return {
        state: pick.finish ? "matched" : "needs-variant",
        image: pick.image,
        name: pick.name,
        finish: pick.finish ? finishLabel(pick.finish) : null,
      };
    }
    return { state: "unmatched", image: null, name: line.trim(), finish: null };
  });
}

/**
 * True while a recorded pick still describes a line: the line names
 * the picked card's number AND the picked card's name. The name check
 * matters because a bare number is a substring of other numbers —
 * without it a "Dark Dragonite 15" pick could attach to
 * "Mew ex 151 · Holo" through the "15" inside "151", or to a different
 * card that happens to share the number.
 */
export function pickStillApplies(line: string, pick: LinePick): boolean {
  if (!pick.number || !line.includes(pick.number)) return false;
  return line.toLowerCase().includes(pick.name.toLowerCase());
}

/**
 * How a textarea line reads once it is matched (Dec 25, Dan on his
 * phone: at a glance it has to be obvious what got matched and what
 * didn't — the thumbnail alone wasn't enough). Matched lines are a
 * deep leaf green and slightly bolder; lines that still need work stay
 * in the ink, full-strength when the card is known but the printing
 * isn't, faded when nothing matched yet. The bold is a text-shadow,
 * not a font-weight: a heavier weight would change glyph widths and
 * the overlay text would wrap on different rows than the textarea
 * text underneath it — the shadow thickens the strokes without
 * moving a single wrap.
 */
export function lineTextClass(state: LineMatchState): string {
  switch (state) {
    case "matched":
      return "desk-line-matched";
    case "needs-variant":
      return "desk-line-needs-variant";
    default:
      return "desk-line-unmatched";
  }
}

/**
 * The row behind a textarea line: matched rows carry the light green
 * wash (desk-line-row-matched in globals.css). Everything else is
 * plain cream, so the wash itself is a state signal, not decoration.
 */
export function lineRowClass(state: LineMatchState): string {
  return state === "matched" ? "desk-line-row-matched" : "";
}

/**
 * Whether a line gets the checkmark at its start in the list box.
 * Matched only — a check is a claim the line is resolved, and only
 * an exact card + exact finish earns it. needs-variant and unmatched
 * leave the slot empty so the text column stays aligned across lines.
 */
export function lineShowsMatchMark(state: LineMatchState): boolean {
  return state === "matched";
}

function GutterThumb({ match }: { match: LineMatch }) {
  const [failed, setFailed] = useState(false);
  const label = match.finish ? `${match.name} · ${match.finish}` : match.name;
  if (match.state === "unmatched") {
    return <span title="Not matched yet" aria-label="Not matched yet" className="h-[22px] w-4 rounded-[2px] border border-dashed border-[#241c14]/25" />;
  }
  const thumb =
    match.image && !failed ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={match.image} alt="" onError={() => setFailed(true)} className="h-[22px] w-4 rounded-[2px] object-cover" loading="lazy" />
    ) : (
      <span className="flex h-[22px] w-4 items-center justify-center rounded-[2px] bg-[#241c14]/10 text-[10px] font-semibold text-[#241c14]/60">
        {match.name[0] ?? "?"}
      </span>
    );
  if (match.state === "matched") {
    return (
      <span title={`Matched: ${label}`} aria-label={`Matched: ${label}`} className="relative block ring-1 ring-[#14532d]/60 rounded-[2px]">
        {thumb}
      </span>
    );
  }
  return (
    <span title={`Needs a printing pick: ${label}`} aria-label={`Needs a printing pick: ${label}`} className="relative block opacity-40">
      {thumb}
      <span className="absolute -right-1 -bottom-1 h-2 w-2 rounded-full bg-[#d4a574] ring-1 ring-[#efe6d4]" />
    </span>
  );
}

export function DeskLineGutter({
  lines,
  matches,
  innerRef,
  lineHeights,
}: {
  lines: string[];
  matches: LineMatch[];
  /** Ref to the scrolling inner column; the Desk sets its transform from the textarea's scroll. */
  innerRef: RefObject<HTMLDivElement | null>;
  /** Measured visual height of each line (px); one row (26px) each when unmeasured. */
  lineHeights?: number[];
}) {
  return (
    <div className="w-8 shrink-0 overflow-hidden" role="list" aria-label="Line matches">
      <div ref={innerRef} className="flex flex-col will-change-transform">
        {lines.map((line, index) => (
          <div
            key={index}
            role="listitem"
            className="flex items-center justify-center"
            style={{ height: lineHeights?.[index] ?? GUTTER_LINE_HEIGHT_PX }}
          >
            <GutterThumb match={matches[index] ?? { state: "unmatched", image: null, name: line.trim(), finish: null }} />
          </div>
        ))}
      </div>
    </div>
  );
}
