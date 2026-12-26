import type { ReactNode } from "react";
import type { GiveawayStatus } from "@/lib/giveaways";
import type { ListingStatus, OfferStatus } from "@/lib/marketplace";
import type { OrderStatus } from "@/lib/orders";

/**
 * The one shared list-row pattern (Dec 25, 2026): thumbnail, then
 * structured title / price / status lines, actions aligned. My Listings,
 * Order History, My Offers, the seller dashboard's recent sales, and
 * every other list view render on this — no more free-flowing text blobs
 * where a word like "active" wraps onto its own line (the "Craigslist
 * look" Dan flagged on My Listings at 390px).
 *
 * Shape, in order:
 *   thumb — a fixed-width slot, never shrinks (card art, or a plain
 *     tile for rows with no art, e.g. offers and plan payments).
 *   body — a title line (truncated) and a meta line underneath.
 *   aside — price and/or actions, stacked and right-aligned, never
 *     shrinks. A second action (e.g. "Convert to auction") just stacks
 *     under the first; the middle keeps its width.
 *
 * The status is always a pill with `whitespace-nowrap`: when space is
 * tight it drops to its own line whole, never mid-word. The meta line
 * is `flex-wrap`, so the pill and the secondary text reflow as units.
 */
export type StatusTone = "gold" | "neutral" | "muted" | "danger" | "outline";

const TONE_CLASSES: Record<StatusTone, string> = {
  gold: "bg-[#d4a574]/25 text-[#ecd0ab]",
  neutral: "bg-white/10 text-[#f3ecdf]",
  muted: "bg-white/5 text-[#b3a694]",
  danger: "bg-red-400/10 text-red-200",
  outline: "border border-dashed border-[#d4a574]/60 text-[#ecd0ab]",
};

/** Non-wrapping status pill. The label is shown as-is (already lowercase in the data); CSS uppercases it. */
export function StatusPill({ label, tone = "neutral" }: { label: string; tone?: StatusTone }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.12em] ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}

/** Status → pill tone, one place so every list agrees. */
export const LISTING_STATUS_TONES: Record<ListingStatus, StatusTone> = {
  active: "gold",
  reserved: "neutral",
  sold: "neutral",
  cancelled: "muted",
  draft: "muted",
  ended: "muted",
};

export const OFFER_STATUS_TONES: Record<OfferStatus, StatusTone> = {
  open: "gold",
  accepted: "neutral",
  declined: "muted",
  withdrawn: "muted",
};

export const ORDER_STATUS_TONES: Record<OrderStatus, StatusTone> = {
  delivered: "gold",
  shipped: "neutral",
  paid: "neutral",
  unpaid: "neutral",
  refunded: "muted",
  cancelled: "muted",
  disputed: "danger",
};

export const GIVEAWAY_STATUS_TONES: Record<GiveawayStatus, StatusTone> = {
  open: "gold",
  drawn: "muted",
};

/** The list itself: rows share dividers instead of floating apart in a gap, so four rows read as four bounded rows. */
export function ListRows({ children }: { children: ReactNode }) {
  return <ul className="flex flex-col divide-y divide-white/10">{children}</ul>;
}

/** One row: thumb, body, aside — all `shrink-0` except the body, which takes the leftover width and truncates. */
export function ListRow({ children }: { children: ReactNode }) {
  return <li className="flex items-center gap-3 py-2.5 text-sm">{children}</li>;
}

/** Title line: one line, truncated, never wraps. */
export function ListRowTitle({ children }: { children: ReactNode }) {
  return <span className="block truncate font-medium text-[#f3ecdf]">{children}</span>;
}

/** The middle column: title line, then the meta line. */
export function ListRowBody({ children }: { children: ReactNode }) {
  return <span className="min-w-0 flex-1">{children}</span>;
}

/** Meta line under the title: pill + secondary text, reflowing as whole units. */
export function ListRowMeta({ children }: { children: ReactNode }) {
  return <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">{children}</span>;
}

/** Secondary text on the meta line (date, condition, "review to publish", …). */
export function ListRowMetaText({ children }: { children: ReactNode }) {
  return <span className="text-xs text-[#b3a694]">{children}</span>;
}

/** Right-hand slot: price and/or actions, stacked and right-aligned. */
export function ListRowAside({ children }: { children: ReactNode }) {
  return <span className="flex shrink-0 flex-col items-end gap-1.5 self-center">{children}</span>;
}

/** The row's price, right-aligned in the aside. */
export function ListRowPrice({ children }: { children: ReactNode }) {
  return <span className="font-serif text-lg leading-none text-[#f3ecdf]">{children}</span>;
}

/** Plain tile for rows with no card art — same slot as a thumbnail, so the text lines still line up. */
export function ListRowTile({ label }: { label: string }) {
  return (
    <span className="flex w-11 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 py-3 text-[10px] font-medium tracking-wide text-[#d4a574] uppercase">
      {label}
    </span>
  );
}
