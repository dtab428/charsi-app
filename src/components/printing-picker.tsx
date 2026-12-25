"use client";

import { Pressable } from "@/components/ui/ripple";
import { editionOf, finishLabel, finishOf, money, printingRank, variantLabel, type Finish } from "@/lib/format";
import type { VariantQuote } from "@/lib/types";

// The World Championship deck version of a LEGEND card is the only
// non-holo print in existence: the pack print is holo-only (Pokemon.com's
// HS—Undaunted checklist: cards 81–90 "come in one foil version"), and
// TCGplayer lists the non-holo as a separate "World Championship Decks"
// product (2011 David Cohen). The variant feed still calls it "normal",
// so a bare "Non-holo" reads like an ordinary printing — it isn't. It
// has a different back and isn't tournament legal. There is no WC logo
// asset in the catalog to show; the label and note carry the disclosure.
function noteFor(key: string, stamped: boolean, worldChampionship: boolean): string {
  const finish = finishOf(key);
  const edition = editionOf(key);
  const shadowless = /shadowless/i.test(key);
  const editionNote =
    edition === "first" && shadowless
      ? "First print run. No drop shadow."
      : edition === "first"
        ? "First print run."
        : edition === "shadowless"
          ? "No Edition 1 stamp, and no drop shadow."
          : edition === "unlimited"
            ? "Later print run."
            : "";
  const finishNote =
    finish === "reverse"
      ? stamped
        ? "Foil everywhere except the art, with the set stamp."
        : "Foil everywhere except the art."
      : finish === "holo"
        ? "Foil on the artwork."
        : finish === "normal"
          ? worldChampionship
            ? "No foil — the World Championship deck print. Different back, not tournament legal."
            : "No foil."
          : "";
  return [editionNote, finishNote].filter(Boolean).join(" ");
}

/**
 * Labels for printings that share a label. Two genuinely different
 * printings can share a label — Expedition Dragonite #9 and #43 both have
 * a reverse holo, so both read "Reverse holo". Hiding one would hide a
 * real printing (and a real price: #9 reverse is ~$700, #43 reverse
 * ~$210), so a label that collides across different cards gets the card
 * number appended: "Reverse holo · #9" vs "Reverse holo · #43". A label
 * with no collision stays bare. Used for the numbered sub-printing rows
 * when no printing meta is passed (see PrintingMeta).
 */
export function printingLabelFor(
  variants: VariantQuote[],
  numbers: Map<string, string | null | undefined>,
): (entry: VariantQuote) => string {
  return (entry) => {
    const base = variantLabel(entry.key);
    const collides = variants.some(
      (other) => other !== entry && variantLabel(other.key) === base && other.cardId !== entry.cardId,
    );
    if (!collides) return base;
    const number = numbers.get(entry.cardId ?? "");
    return number ? `${base} · #${number}` : base;
  };
}

/** Card number / rarity for a printing, used to label the numbered
    sub-printings inside a finish. Keyed by card id. */
export type PrintingMeta = {
  number: string;
  printedTotal?: number | null;
  rarity?: string | null;
};

// Dan's model (Dec 25): a card has exactly three finishes — Non-holo,
// Reverse holo, Holo. The card number is a property of the selected
// PRINTING, never a separate variant. Two numbers can share one finish
// (Expedition Dragonite #9 and #43 both have a reverse holo, ~$700 vs
// ~$210), so the finish is the pill and the numbered printings live
// underneath it as a sub-list, each with its own price. Prices always
// follow the exact selected printing (number + finish), never a blend
// across numbers.
const FINISH_ORDER: Finish[] = ["normal", "reverse", "holo"];

type FinishGroup = {
  /** The finish, or null for a variant key with no known finish (a future
      feed finish) — those group by their raw key instead. */
  finish: Finish | null;
  key: string;
  entries: VariantQuote[];
};

function numberOf(entry: VariantQuote, printings: Map<string, PrintingMeta> | undefined, captionFor: ((entry: VariantQuote) => string) | undefined): number {
  const meta = entry.cardId ? printings?.get(entry.cardId) : undefined;
  const raw = meta?.number ?? captionFor?.(entry) ?? "";
  const match = /^0*(\d+)/.exec(raw);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function groupVariants(
  variants: VariantQuote[],
  printings: Map<string, PrintingMeta> | undefined,
  captionFor: ((entry: VariantQuote) => string) | undefined,
): FinishGroup[] {
  // Same label, same printing, listed twice is one pill, not two.
  const seen = new Set<string>();
  const ordered = variants
    .slice()
    .sort((a, b) => printingRank(a.key) - printingRank(b.key) || numberOf(a, printings, captionFor) - numberOf(b, printings, captionFor))
    .filter((entry) => {
      const identity = `${entry.cardId ?? ""}:${entry.key}`;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    })
    .slice(0, 8);
  const groups: FinishGroup[] = [];
  for (const entry of ordered) {
    const finish = finishOf(entry.key);
    const key = finish ?? `key:${entry.key}`;
    let group = groups.find((candidate) => candidate.key === key);
    if (!group) {
      group = { finish, key, entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
  }
  // Dan's order: Non-holo, Reverse holo, Holo. Unknown finishes last.
  return groups.sort((a, b) => {
    const aRank = a.finish ? FINISH_ORDER.indexOf(a.finish) : FINISH_ORDER.length;
    const bRank = b.finish ? FINISH_ORDER.indexOf(b.finish) : FINISH_ORDER.length;
    return aRank - bRank;
  });
}

export function PrintingPicker({
  variants,
  activeKey,
  activeCardId = null,
  needsPick,
  missing,
  stamped = false,
  worldChampionship = false,
  onPick,
  hrefFor,
  captionFor,
  labelFor,
  printings,
}: {
  variants: VariantQuote[];
  activeKey: string | null;
  activeCardId?: string | null;
  needsPick: boolean;
  missing: Finish | null;
  stamped?: boolean;
  /** This card's non-holo print is the World Championship deck version (LEGEND cards). */
  worldChampionship?: boolean;
  onPick?: (cardId: string, key: string) => void;
  hrefFor?: (entry: VariantQuote) => string;
  captionFor?: (entry: VariantQuote) => string;
  /** Override for a printing's label — used to disambiguate printings that
      share a label (see printingLabelFor). Now only a fallback for the
      numbered sub-printing rows when no printing meta is passed. */
  labelFor?: (entry: VariantQuote) => string;
  /** Number / rarity per card id, for the numbered sub-printing rows.
      When absent the rows fall back to captionFor (the card number). */
  printings?: Map<string, PrintingMeta>;
}) {
  const groups = groupVariants(variants, printings, captionFor);
  const total = groups.reduce((count, group) => count + group.entries.length, 0);
  if (total < 2 && !missing) return null;

  const activeFinish = finishOf(activeKey);
  const isActiveEntry = (entry: VariantQuote) =>
    entry.key === activeKey && (!activeCardId || !entry.cardId || entry.cardId === activeCardId);
  const activeGroup =
    groups.find((group) => group.entries.some(isActiveEntry)) ?? groups.find((group) => group.finish !== null && group.finish === activeFinish) ?? null;
  const activeEntry = activeGroup?.entries.find(isActiveEntry) ?? null;

  const isSelected = (group: FinishGroup) =>
    group.finish !== null ? group.finish === activeFinish : group.entries.some(isActiveEntry);

  // The entry a finish pill picks: the printing already selected in that
  // finish, else the first printing of the finish.
  const pickTarget = (group: FinishGroup) => (group === activeGroup && activeEntry ? activeEntry : group.entries[0]);

  // "#9/165 · Holo Rare" — the number is a property of the printing, and
  // the edition is named only when one finish mixes editions.
  const detailFor = (entry: VariantQuote, group: FinishGroup): string => {
    const meta = entry.cardId ? printings?.get(entry.cardId) : undefined;
    const number = meta ? (meta.printedTotal ? `${meta.number}/${meta.printedTotal}` : meta.number) : (captionFor?.(entry) ?? "");
    const parts: string[] = [];
    const editions = new Set(group.entries.map((other) => editionOf(other.key) ?? ""));
    if (editions.size > 1) {
      const edition = editionOf(entry.key);
      if (edition === "first") parts.push("1st Edition");
      else if (edition === "shadowless") parts.push("Shadowless");
      else if (edition === "unlimited") parts.push("Unlimited");
    }
    if (number) parts.push(`#${number}`);
    if (meta?.rarity) parts.push(meta.rarity);
    if (parts.length > 0) return parts.join(" · ");
    return labelFor?.(entry) ?? variantLabel(entry.key);
  };

  const subRow = (entry: VariantQuote, group: FinishGroup) => {
    const selected = isActiveEntry(entry);
    const price = entry.market != null ? `${money(entry.market, entry.currency)} raw` : "No price yet";
    return (
      <Pressable
        key={`${entry.cardId ?? ""}:${entry.key}`}
        sameTab={Boolean(hrefFor)}
        href={hrefFor?.(entry)}
        onClick={onPick ? () => onPick(entry.cardId ?? "", entry.key) : undefined}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs ${
          selected ? "border-transparent bg-[#efe6d4] text-[#241c14]" : "border-white/15 hover:bg-white/10"
        }`}
      >
        <span>{detailFor(entry, group)}</span>
        <span className={selected ? "shrink-0 text-[#241c14]/70" : "shrink-0 text-[#d4a574]"}>{price}</span>
      </Pressable>
    );
  };

  const pillLabel = (group: FinishGroup, large: boolean) => {
    if (group.finish === null) return variantLabel(group.entries[0].key);
    if (large && worldChampionship && group.finish === "normal") return "Non-holo · World Championship deck";
    return finishLabel(group.finish);
  };

  const pill = (group: FinishGroup) => {
    const target = pickTarget(group);
    const selected = isSelected(group);
    return (
      <Pressable
        key={group.key}
        sameTab={Boolean(hrefFor)}
        href={hrefFor?.(target)}
        onClick={onPick ? () => onPick(target.cardId ?? "", target.key) : undefined}
        className={`rounded-full border px-2.5 py-1 text-xs ${selected ? "border-transparent bg-[#efe6d4] text-[#241c14]" : "border-white/15 hover:bg-white/10"}`}
      >
        {pillLabel(group, false)}
      </Pressable>
    );
  };

  if (needsPick) {
    return (
      <div role="group" aria-label="Choose a printing" className="rounded-2xl border-2 border-[#f0d7a4] bg-[#2a2216] p-4 shadow-[0_0_0_4px_rgba(240,215,164,0.12)]">
        <p className="font-serif text-xl italic text-[#f3ecdf]">Which printing do you mean?</p>
        <p className="mt-1 text-xs leading-relaxed text-[#d8c9ab]">These printings are easy to mix up. The picture and the price change with each one, so pick one to continue.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {groups.map((group) => {
            const target = pickTarget(group);
            const caption = group.entries.length === 1 ? captionFor?.(target) : undefined;
            const body = (
              <>
                <span className="text-base font-medium">{pillLabel(group, true)}</span>
                {caption ? <span className="text-[11px] text-[#d4a574]">{caption}</span> : null}
                <span className="text-xs leading-snug text-[#b3a694]">{noteFor(target.key, stamped, worldChampionship)}</span>
                {group.entries.length > 1 ? (
                  <span className="mt-1 flex w-full flex-col gap-1">{group.entries.map((entry) => subRow(entry, group))}</span>
                ) : null}
              </>
            );
            const classes = "flex min-w-[10.5rem] flex-1 flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left";
            if (group.entries.length === 1) {
              return (
                <Pressable
                  key={group.key}
                  sameTab={Boolean(hrefFor)}
                  href={hrefFor?.(target)}
                  onClick={onPick ? () => onPick(target.cardId ?? "", target.key) : undefined}
                  className={`${classes} border-[#f0d7a4]/50 bg-[#14110e] hover:bg-white/10`}
                >
                  {body}
                </Pressable>
              );
            }
            // A finish with several printings is not itself a pick — the
            // numbered printings inside it are.
            return (
              <div key={group.key} className={`${classes} border-[#f0d7a4]/50 bg-[#14110e]`}>
                {body}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label="Finish" className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">Finish</span>
        {groups.map((group) => pill(group))}
      </div>
      {activeGroup && activeGroup.entries.length > 1 ? (
        <div role="group" aria-label="Printings" className="flex flex-col gap-1">
          {activeGroup.entries.map((entry) => subRow(entry, activeGroup))}
        </div>
      ) : null}
      {missing ? <p className="text-[11px] leading-relaxed text-[#d4a574]">There’s no {variantLabel(missing === "reverse" ? "reverseHolofoil" : missing === "holo" ? "holofoil" : "normal").toLowerCase()} price in the feeds for this card, so a different printing is showing. Pick the one you want above.</p> : null}
    </div>
  );
}
