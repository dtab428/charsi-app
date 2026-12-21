"use client";

import { Pressable } from "@/components/ui/ripple";
import { editionOf, finishOf, printingRank, variantLabel, type Finish } from "@/lib/format";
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
 * Labels for the printing pills. Two genuinely different printings can
 * share a label — Expedition Dragonite #9 and #43 both have a reverse
 * holo, so both pills read "Reverse holo". Hiding one would hide a real
 * printing (and a real price: #9 reverse is ~$700, #43 reverse ~$210),
 * so a label that collides across different cards gets the card number
 * appended: "Reverse holo · #9" vs "Reverse holo · #43". A label with no
 * collision stays bare.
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
  /** Override for a pill's label — used to disambiguate printings that
      share a label (see printingLabelFor). Defaults to variantLabel. */
  labelFor?: (entry: VariantQuote) => string;
}) {
  // Same label, same printing, listed twice is one pill, not two.
  const seen = new Set<string>();
  const ordered = variants
    .slice()
    .sort((a, b) => printingRank(a.key) - printingRank(b.key))
    .filter((entry) => {
      const identity = `${entry.cardId ?? ""}:${entry.key}`;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    })
    .slice(0, 8);
  if (ordered.length < 2 && !missing) return null;

  const option = (entry: VariantQuote, large: boolean) => {
    const selected = entry.key === activeKey && (!activeCardId || !entry.cardId || entry.cardId === activeCardId);
    const base = large
      ? "flex min-w-[10.5rem] flex-1 flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left"
      : "rounded-full border px-2.5 py-1 text-xs";
    const tone = selected ? "border-transparent bg-[#efe6d4] text-[#241c14]" : large ? "border-[#f0d7a4]/50 bg-[#14110e] hover:bg-white/10" : "border-white/15 hover:bg-white/10";
    const caption = captionFor?.(entry);
    const isWorldChampionshipNonHolo = worldChampionship && finishOf(entry.key) === "normal";
    const label = large && isWorldChampionshipNonHolo ? "Non-holo · World Championship deck" : (labelFor?.(entry) ?? variantLabel(entry.key));
    return (
      <Pressable
        key={`${entry.cardId ?? ""}:${entry.key}`}
        sameTab={Boolean(hrefFor)}
        href={hrefFor?.(entry)}
        onClick={onPick ? () => onPick(entry.cardId ?? "", entry.key) : undefined}
        className={`${base} ${tone}`}
      >
        <span className={large ? "text-base font-medium" : ""}>{label}</span>
        {large && caption ? <span className={`text-[11px] ${selected ? "text-[#241c14]/70" : "text-[#d4a574]"}`}>{caption}</span> : null}
        {large ? <span className={`text-xs leading-snug ${selected ? "text-[#241c14]/75" : "text-[#b3a694]"}`}>{noteFor(entry.key, stamped, worldChampionship)}</span> : null}
      </Pressable>
    );
  };

  if (needsPick) {
    return (
      <div role="group" aria-label="Choose a printing" className="rounded-2xl border-2 border-[#f0d7a4] bg-[#2a2216] p-4 shadow-[0_0_0_4px_rgba(240,215,164,0.12)]">
        <p className="font-serif text-xl italic text-[#f3ecdf]">Which printing do you mean?</p>
        <p className="mt-1 text-xs leading-relaxed text-[#d8c9ab]">These printings are easy to mix up. The picture and the price change with each one, so pick one to continue.</p>
        <div className="mt-3 flex flex-wrap gap-2">{ordered.map((entry) => option(entry, true))}</div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label="Printing" className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">Printing</span>
        {ordered.map((entry) => option(entry, false))}
      </div>
      {missing ? <p className="text-[11px] leading-relaxed text-[#d4a574]">There’s no {variantLabel(missing === "reverse" ? "reverseHolofoil" : missing === "holo" ? "holofoil" : "normal").toLowerCase()} price in the feeds for this card, so a different printing is showing. Pick the one you want above.</p> : null}
    </div>
  );
}
