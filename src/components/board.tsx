"use client";

import { Tooltip } from "@/components/tooltip";
import { CardPicture } from "@/components/card-picture";
import { Slab } from "@/components/slab";
import { Button } from "@/components/ui/button";
import { Check, Copy, Save, Trash2, X } from "lucide-react";
import { AddToCollection } from "@/components/add-to-collection";
import { HoldingToggles } from "@/components/holding-toggles";
import { CardMarket, ConditionControls } from "@/components/market";
import { GradedSalesPanel } from "@/components/graded-sales-panel";
import { PrintingPicker, printingLabelFor } from "@/components/printing-picker";
import { Pressable } from "@/components/ui/ripple";
import { mergePrintings, printingFamily, resolveActive, shownPicture } from "@/lib/facts";
import { coversEditionStamp, editionOf, finishOf, releaseYear, reverseStamp, variantLabel, type Finish } from "@/lib/format";
import { cardHref, printingSlug } from "@/lib/printing";
import { COMPANIES, GRADES, type Company, type Filters } from "@/lib/feed";
import { emptyLane } from "@/lib/links";
import { WEAR_LABEL, type Wear } from "@/lib/wear";
import type { ListingLane, Pin, PriceQuote, PublicCard, ResolveItem } from "@/lib/types";

export type View = { condition: "all" | "raw" | Company; grade: string; wear: Wear | "any" };

export type ZoomShot = { card: PublicCard; src: string; finish: Finish | null; stamp: string; badge: boolean };

export type DeskItem = ResolveItem & { key: string; slot: number; included: boolean; picked: string | null; view: View | null };

const emptyPin: Pin = { source: "discord", price: "", note: "" };

function printed(card: PublicCard): string {
  const number = card.printedTotal ? `${card.number}/${card.printedTotal}` : card.number;
  const year = releaseYear(card.releaseDate);
  return [card.setName, year, number].filter(Boolean).join(" · ");
}

function legal(card: PublicCard): string {
  if (card.standard === "Legal") return "Standard";
  if (card.expanded === "Legal") return "Expanded";
  if (card.standard === "Banned") return "Not Standard";
  return "";
}

export function typedView(
  grading: DeskItem["grading"],
  condition?: DeskItem["condition"],
  rawCondition?: boolean,
  fallbackGrade?: string,
): View | null {
  if (grading) {
    const company = COMPANIES.find((entry) => entry === grading.company);
    if (company) {
      const allowed = GRADES[company];
      if (grading.grade === null) return { condition: company, grade: "10", wear: "NM" };
      const wanted = Number(grading.grade);
      const nearest = allowed.includes(grading.grade) ? grading.grade : allowed.slice().sort((a, b) => Math.abs(Number(a) - wanted) - Math.abs(Number(b) - wanted))[0];
      return { condition: company, grade: nearest ?? "10", wear: "NM" };
    }
  }
  // A raw-card condition ("near mint charizard") becomes the view's
  // wear filter; "raw" alone becomes the raw view. A slab's wear is
  // its grade, so a graded line never takes this branch.
  if (condition) return { condition: "raw", grade: fallbackGrade ?? "any", wear: condition };
  if (rawCondition) return { condition: "raw", grade: fallbackGrade ?? "any", wear: "any" };
  return null;
}

function Face({
  card,
  src,
  finish,
  badge,
  slab,
  onZoom,
}: {
  card: PublicCard;
  src: string;
  finish: ReturnType<typeof finishOf>;
  badge: boolean;
  slab: { company: string; grade: string } | null;
  onZoom: (shot: ZoomShot) => void;
}) {
  const stamp = finish === "reverse" ? reverseStamp(card.setId) : "";
  const picture = <CardPicture src={src} alt={card.name} finish={finish} badge={badge} stamp={stamp} width={245} height={342} />;
  return (
    <Pressable onClick={() => onZoom({ card, src, finish, stamp, badge })} className="block w-full rounded-md text-left">
      {slab ? (
        <Slab company={slab.company} grade={slab.grade}>
          {picture}
        </Slab>
      ) : (
        picture
      )}
    </Pressable>
  );
}

function Actions({
  item,
  onInclude,
  onRemove,
  onCopy,
  onSave,
  printing,
  filters,
}: {
  item: DeskItem;
  onInclude: (key: string, included: boolean) => void;
  onRemove: (key: string) => void;
  onCopy: (card: PublicCard) => void;
  onSave: (card: PublicCard) => void;
  printing: string | null;
  filters: Filters;
}) {
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {item.card ? (
        <Button type="button" size="sm" variant={item.included ? "default" : "outline"} className="gap-1.5" onClick={() => onInclude(item.key, !item.included)}>
          {item.included ? <Check className="size-4 shrink-0" aria-hidden /> : <X className="size-4 shrink-0" aria-hidden />}
          {item.included ? "On the sheet" : "Off the sheet"}
        </Button>
      ) : null}
      {item.card ? (
        <Button type="button" size="sm" variant="secondary" className="gap-1.5" onClick={() => item.card && onCopy(item.card)}>
          <Copy className="size-4 shrink-0" aria-hidden />
          Copy
        </Button>
      ) : null}
      {item.card ? (
        <Button type="button" size="sm" variant="secondary" className="gap-1.5" onClick={() => item.card && onSave(item.card)}>
          <Save className="size-4 shrink-0" aria-hidden />
          Save
        </Button>
      ) : null}
      {item.card ? <AddToCollection key={`${filters.condition}-${filters.grade}-${filters.wear}-${printing ?? ""}`} card={item.card} printing={printing} initialCondition={filters.condition} initialGrade={filters.grade} initialWear={filters.wear} /> : null}
      <Button type="button" size="sm" variant="destructive" className="gap-1.5" onClick={() => onRemove(item.key)}>
        <Trash2 className="size-4 shrink-0" aria-hidden />
        Remove
      </Button>
    </div>
  );
}

function CardDesk({
  item,
  quote,
  loadingQuotes,
  lanes,
  pin,
  filters,
  onPin,
  onInclude,
  onRemove,
  onChoose,
  onPick,
  onView,
  onCopy,
  onSave,
  onZoom,
  columns,
  quotes,
}: {
  item: DeskItem;
  quote: PriceQuote | null | undefined;
  quotes: Record<string, PriceQuote | null>;
  loadingQuotes: boolean;
  lanes: { auctions: ListingLane; buyNow: ListingLane } | undefined;
  pin: Pin;
  filters: Filters;
  onPin: (pin: Pin) => void;
  onInclude: (key: string, included: boolean) => void;
  onRemove: (key: string) => void;
  onChoose: (key: string, card: PublicCard) => void;
  onPick: (key: string, cardId: string, variantKey: string) => void;
  onView: (key: string, view: View) => void;
  onCopy: (card: PublicCard) => void;
  onSave: (card: PublicCard) => void;
  onZoom: (shot: ZoomShot) => void;
  columns: 1 | 2;
}) {
  const card = item.card;
  const pickedKey = item.picked;
  const family = card ? printingFamily(card, item.alternatives) : [];
  const outside = item.alternatives.filter((alt) => !family.some((member) => member.id === alt.id));
  const printings = mergePrintings(
    family.map((member) => ({
      cardId: member.id,
      variants: quotes[member.id]?.variants ?? [],
    })),
  );
  const loaded = family.length > 0 && family.every((member) => quotes[member.id] !== undefined);
  const view = item.view ?? { condition: filters.condition, grade: filters.grade, wear: filters.wear };
  const cardFilters: Filters = { ...filters, condition: view.condition, grade: view.grade, wear: view.wear };
  const active = resolveActive({ finish: item.finish, modifiers: item.modifiers, variants: printings, pickedKey, pickedCardId: card?.id, loaded });
  const activeKey = active.key;
  const shown = family.find((member) => member.id === (active.cardId ?? card?.id)) ?? card;
  const shownQuote = shown ? quotes[shown.id] : quote;
  const waiting = !pickedKey && family.some((member) => quotes[member.id] === undefined);
  const unsettled = (item.status === "ambiguous" || item.status === "unmatched") && outside.length > 0;
  const hold = !unsettled && (active.needsPick || waiting);
  const dim = hold ? "pointer-events-none opacity-30 transition-opacity select-none" : "transition-opacity";
  const printing = activeKey ? printingSlug(activeKey) : null;
  const finish = finishOf(activeKey);
  const asking = !unsettled && !pickedKey && (active.needsPick || (waiting && family.length > 1));
  const picture = shown ? shownPicture(shownQuote?.variants ?? printings, activeKey, finish, shown.small, shown.large, active.cardId) : "";
  const auctions = shown ? lanes?.auctions ?? emptyLane(shown, "auction") : null;
  const buyNow = shown ? lanes?.buyNow ?? emptyLane(shown, "bin") : null;

  // Jump targets land below the sticky strip, not under it. The old
  // 224px margin guessed the header height the same way the old top-36
  // did — and it only ever cleared because the strip itself sat too
  // high. Once the strip sits at the header's measured height, a
  // jumped-to card needs header (~180px at 390px) + strip (~66px) ≈
  // 246px of clearance, more than 224px. The margin now reads the
  // header's measured height and adds the strip's height (py-2 +
  // 50px thumb ≈ 66px, rounded to 4.5rem). Dec 25: the desktop
  // scroll-margin override is gone — it was tuned for the strip
  // sitting at top-16, and with the strip at the measured height at
  // every width the same formula clears it on desktop too (the
  // desktop header wraps to two rows, ~101px, so the old 144px
  // margin would have landed jumped-to cards under the strip).
  return (
    <li id={`desk-card-${item.key}`} className="scroll-mt-[calc(var(--site-header-height,9rem)+4.5rem)] rounded-[24px] border border-white/10 bg-[#1c1814]/80 p-3 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:gap-5">
        <div inert={hold} className={`${dim} ${columns === 2 ? "w-28 shrink-0 self-start sm:w-32" : "w-28 shrink-0 self-start sm:w-40 lg:w-48"}`}>
          {shown ? (
            <div>
              <Face card={shown} src={picture} finish={finish} badge={printings.length > 1} slab={view.condition === "raw" || view.condition === "all" ? null : { company: view.condition, grade: view.grade }} onZoom={onZoom} />
            </div>
          ) : (
            <div className="flex aspect-[63/88] items-end rounded-md border border-dashed border-white/15 p-2 text-xs text-[#b3a694]">{item.raw}</div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="min-w-0 font-serif text-2xl leading-none tracking-tight sm:text-3xl">
                {shown ? (
                  <a href={cardHref(shown.id, printing)} className="hover:underline">
                    {shown.name}
                  </a>
                ) : (
                  item.raw
                )}
              </h3>
              {item.quantity > 1 ? <span className="text-sm text-[#d4a574]">×{item.quantity}</span> : null}
              {shown ? <span className="ml-auto"><HoldingToggles cardId={shown.id} printing={printing} condition={view.condition} grade={view.grade} wear={view.wear} /></span> : null}
            </div>
            {shown ? (
              <p className="mt-1 text-xs text-[#b3a694]">
                {asking ? `${printed(shown)} · which printing?` : `${printed(shown)} · ${printings.length > 1 && activeKey ? variantLabel(activeKey) : shown.rarity}`}
              </p>
            ) : null}
            {coversEditionStamp(activeKey) ? <p className="mt-1 text-xs leading-snug text-[#b3a694]">{editionOf(activeKey) === "shadowless" ? "Shadowless" : "Unlimited"} has no Edition 1 stamp, so it’s covered on this photo.</p> : null}
          </div>
          {/* How the line was read, tucked one tap away (Dec 25, Dan on
              his phone: the "Heard …" line plus the read-as explanation
              took a whole block under every matched card). The Heard
              line stays — one short line — and the explanation notes
              live in the tooltip next to it. Rows with no card keep
              their notes inline: there the notes explain why nothing
              matched, and there is no matched line to tuck them behind. */}
          {shown && item.notes.length > 0 ? (
            <p className="mt-1 flex items-center gap-1.5 text-xs text-[#d4a574]/90">
              <span>Heard “{item.raw}”</span>
              <Tooltip label="How this line was read">
                {item.notes.map((note) => (
                  <span key={note} className="block">
                    {note}
                  </span>
                ))}
              </Tooltip>
            </p>
          ) : (
            <p className="mt-1 text-xs text-[#d4a574]/90">Heard “{item.raw}”</p>
          )}
          {!item.grading && (item.condition || item.rawCondition) ? (
            <p className="mt-1 flex flex-wrap gap-1.5">
              {item.rawCondition ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-[#f3ecdf]">Raw</span> : null}
              {item.condition ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-[#f3ecdf]">{WEAR_LABEL[item.condition]}</span> : null}
            </p>
          ) : null}
          {item.corrections.map((correction) => (
            <p key={correction} className="text-xs text-[#f3ecdf]/80">{correction}</p>
          ))}
          {!shown &&
            item.notes.map((note) => (
              <p key={note} className="mt-1 text-xs leading-snug text-[#b3a694]">
                {note}
              </p>
            ))}
          {item.status === "ambiguous" && outside.length > 0 ? (
            <p className="mt-2 text-xs leading-relaxed text-[#f3ecdf]">
              <span className="mr-1.5 rounded-full bg-[#f0d7a4] px-2 py-0.5 text-[10px] font-semibold text-[#1c1814]">Selected</span>
              This is the closest match — the prices and listings below are for this card. Nothing to do if it looks right.
            </p>
          ) : null}
          {item.status === "unmatched" ? <p className="mt-2 text-xs text-[#f3ecdf]">Nothing sat close enough.</p> : null}
          {(item.status === "ambiguous" || item.status === "unmatched") && outside.length > 0 ? (
            <>
              <p className="mt-2 text-xs text-[#b3a694]">{item.status === "ambiguous" ? "Not the right one? Switch to:" : "Closest matches — pick one:"}</p>
              <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                {outside.map((alt) => (
                  <Pressable key={alt.id} onClick={() => onChoose(item.key, alt)} className="w-28 shrink-0 rounded-sm text-left">
                    <CardPicture src={alt.small} alt={alt.name} finish={null} width={56} height={78} className="rounded-sm bg-[#2a241e]" />
                    <span className="mt-1 block text-[10px] leading-tight text-[#b3a694]">
                      {alt.setName}
                      <br />
                      {alt.printedTotal ? `${alt.number}/${alt.printedTotal}` : alt.number}
                      {alt.rarity ? ` · ${alt.rarity}` : ""}
                    </span>
                  </Pressable>
                ))}
              </div>
            </>
          ) : null}
          {shown ? (
            <p inert={hold} className={`mt-2 text-xs leading-relaxed text-[#b3a694] ${dim}`}>
              {[shown.supertype, shown.subtypes.filter((sub) => sub !== shown.supertype).join(" "), shown.hp ? `${shown.hp} HP` : "", shown.types.join(" / "), legal(shown), shown.regulation ? `Reg ${shown.regulation}` : "", shown.artist]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
          {asking && waiting ? (
            <div className="mt-4 rounded-2xl border-2 border-[#f0d7a4] bg-[#2a2216] p-4">
              <p className="font-serif text-xl italic text-[#f3ecdf]">Which printing do you mean?</p>
              <p className="mt-1 text-xs leading-relaxed text-[#d8c9ab]">
                Checking {family.map((member) => (member.printedTotal ? `${member.number}/${member.printedTotal}` : member.number)).join(" and ")}. The price depends on which one this is.
              </p>
            </div>
          ) : null}
          {waiting && !asking ? <p className="mt-4 text-xs text-[#b3a694]">Checking the price.</p> : null}
          {shown && !hold ? (
            <div className="mt-3 flex flex-col gap-2 rounded-2xl border border-white/10 bg-black/20 p-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6">
              <ConditionControls
                label="This card"
                condition={view.condition}
                grade={view.grade}
                wear={view.wear}
                onChange={(condition, grade) => onView(item.key, { condition, grade, wear: condition === "raw" ? view.wear : "any" })}
                onWear={(wear) => onView(item.key, { condition: "raw", grade: view.grade, wear })}
              />
            </div>
          ) : null}
          {/* Grade/raw control sits above the market: the things that
              change (live + sold listings) live below the control that
              changes them, so switching grade never moves the control
              under the user's finger or jumps the page. */}
          {/* Graded view: the same recorded-sales panel the card page
              renders (Dan Dec 25 ~5:15pm) — the Desk never had it, so
              a graded card showed the comp number but no sales list.
              Same component, same /api/sales path as the card page, so
              the lookup fixes land here too. Raw/all views have no
              graded panel anywhere, so nothing renders there. The
              panel fetches its own data, so it is not gated on the
              eBay lanes the market section below waits on. No
              ebayHref: the Desk has no sold-eBay search URL handy;
              the footer link stays card-page-only for now. */}
          {shown && !hold && cardFilters.condition !== "raw" && cardFilters.condition !== "all" ? (
            <div className="mt-4">
              <GradedSalesPanel
                key={`${shown.id}-${activeKey ?? ""}-${cardFilters.condition}-${cardFilters.grade}`}
                cardId={shown.id}
                printSlug={printing}
                company={cardFilters.condition}
                grade={cardFilters.grade}
              />
            </div>
          ) : null}
          {shown && !hold && auctions && buyNow ? (
            <CardMarket
              card={shown}
              modifiers={item.modifiers}
              quote={shownQuote ?? null}
              loading={loadingQuotes}
              auctions={auctions}
              buyNow={buyNow}
              pin={pin}
              onPin={onPin}
              filters={cardFilters}
              variantKey={activeKey}
            />
          ) : null}
          {!unsettled && card && printings.length > 0 && !waiting ? (
            <div className="mt-4">
              <PrintingPicker
                variants={printings}
                activeKey={activeKey}
                activeCardId={shown?.id ?? null}
                needsPick={active.needsPick}
                missing={active.missing}
                stamped={Boolean(reverseStamp(card.setId))}
                worldChampionship={shown?.subtypes.includes("LEGEND") ?? false}
                labelFor={printingLabelFor(
                  printings,
                  new Map(family.map((member) => [member.id, member.number])),
                )}
                captionFor={(entry) => {
                  if (family.length < 2) return "";
                  const owner = family.find((member) => member.id === entry.cardId);
                  if (!owner) return "";
                  return owner.printedTotal ? `${owner.number}/${owner.printedTotal}` : owner.number;
                }}
                onPick={(cardId, variantKey) => onPick(item.key, cardId, variantKey)}
              />
            </div>
          ) : null}
          <div inert={hold} className={dim}>
            <Actions item={item} onInclude={onInclude} onRemove={onRemove} onCopy={onCopy} onSave={onSave} printing={printing} filters={cardFilters} />
          </div>
        </div>
      </div>
    </li>
  );
}

export function Board({
  items,
  quotes,
  loadingQuotes,
  lanes,
  pins,
  filters,
  onPin,
  onInclude,
  onRemove,
  onChoose,
  onPick,
  onView,
  onCopy,
  onSave,
  onZoom,
  columns,
}: {
  items: DeskItem[];
  quotes: Record<string, PriceQuote | null>;
  loadingQuotes: boolean;
  lanes: Record<string, { auctions: ListingLane; buyNow: ListingLane }>;
  pins: Record<string, Pin>;
  filters: Filters;
  onPin: (id: string, pin: Pin) => void;
  onInclude: (key: string, included: boolean) => void;
  onRemove: (key: string) => void;
  onChoose: (key: string, card: PublicCard) => void;
  onPick: (key: string, cardId: string, variantKey: string) => void;
  onView: (key: string, view: View) => void;
  onCopy: (card: PublicCard) => void;
  onSave: (card: PublicCard) => void;
  onZoom: (shot: ZoomShot) => void;
  columns: 1 | 2;
}) {
  return (
    <ul className={columns === 2 ? "grid items-start gap-4 xl:grid-cols-2" : "flex flex-col gap-4"}>
      {items.map((item) => {
        const card = item.card;
        return (
          <CardDesk
            key={item.key}
            item={item}
            quote={card ? quotes[card.id] : undefined}
            quotes={quotes}
            loadingQuotes={loadingQuotes}
            lanes={card ? lanes[card.id] : undefined}
            pin={card ? pins[card.id] ?? emptyPin : emptyPin}
            filters={filters}
            onPin={(next) => card && onPin(card.id, next)}
            onInclude={onInclude}
            onRemove={onRemove}
            onChoose={onChoose}
            onPick={onPick}
            onView={onView}
            onCopy={onCopy}
            onSave={onSave}
            onZoom={onZoom}
            columns={columns}
          />
        );
      })}
    </ul>
  );
}
