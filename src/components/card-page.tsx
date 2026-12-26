"use client";

import Link from "next/link";
import { CardPicture } from "@/components/card-picture";
import { Slab } from "@/components/slab";
import { useEffect, useState, type ReactNode } from "react";
import { SiteHeader } from "@/components/account-menu";
import { HoldingsProvider, HoldingToggles } from "@/components/holding-toggles";
import { AddToCollection } from "@/components/add-to-collection";
import { WishlistAlertToggles } from "@/components/wishlist-alert-toggles";
import { useCurrency } from "@/components/currency";
import { CardMarket, MarketFilters } from "@/components/market";
import { CharsiListings } from "@/components/charsi-listings";
import { GradedSalesPanel } from "@/components/graded-sales-panel";
import { PriceChart, type ChartPoint } from "@/components/price-chart";
import { ChartSkeleton } from "@/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";
import { PrintingPicker, printingLabelFor } from "@/components/printing-picker";
import { aliasesForCard } from "@/lib/card-aliases";
import { mergePrintings, printingOwner, resolveActive, saleAverages, shownPicture, variantFor } from "@/lib/facts";
import { DEFAULT_FILTERS, type Filters } from "@/lib/feed";
import { coversEditionStamp, editionOf, finishOf, releaseYear, reverseStamp, quoteDate, variantLabel } from "@/lib/format";
import { ebaySearchUrl, emptyLane, finishTerm } from "@/lib/links";
import { cardHref, findPrinting, printingSlug } from "@/lib/printing";
import type { Snapshot } from "@/lib/history";
import type { ListingLane, Pin, PriceQuote, PublicCard } from "@/lib/types";

const NO_PIN: Pin = { source: "discord", price: "", note: "" };

function facts(card: PublicCard, owner: PublicCard): [string, string][] {
  const rows: [string, string][] = [
    ["Set", `${card.setName}${card.series ? ` (${card.series})` : ""}`],
    // The number belongs to the selected printing, not the page's base
    // row — Skyridge Umbreon Holo is H30/144, not 32/144.
    ["Number", owner.printedTotal ? `${owner.number}/${owner.printedTotal}` : owner.number],
    ["Rarity", owner.rarity || "—"],
    ["Type", [card.supertype, ...card.subtypes.filter((sub) => sub !== card.supertype)].join(" · ")],
  ];
  // Community nicknames (Dec 25): the official name stays the title —
  // this is only the hint that explains a nickname match, e.g. Moonbreon.
  const knownAs = aliasesForCard(card.id);
  if (knownAs.length) rows.push(["Also known as", knownAs.join(" · ")]);
  if (card.hp) rows.push(["HP", card.hp]);
  if (card.types.length) rows.push(["Energy", card.types.join(" / ")]);
  if (card.regulation) rows.push(["Regulation", card.regulation]);
  rows.push(["Artist", card.artist || "—"]);
  if (card.releaseDate) rows.push(["Released", card.releaseDate]);
  return rows;
}

export function CardPage({
  card,
  printing,
  siblings = [],
  solds,
  priceHistory,
}: {
  card: PublicCard;
  printing: string | null;
  siblings?: PublicCard[];
  /** Server-rendered sold-price sections for the selected print, passed in by the card page route. */
  solds?: ReactNode;
  priceHistory?: ReactNode;
}) {
  const [quote, setQuote] = useState<PriceQuote | null | undefined>(undefined);
  const [siblingQuotes, setSiblingQuotes] = useState<Record<string, PriceQuote | null>>({});
  const [loading, setLoading] = useState(true);
  const [lanes, setLanes] = useState<{ id: string; auctions: ListingLane; buyNow: ListingLane }[] | null>(null);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [historyCardId, setHistoryCardId] = useState<string | null>(null);
  // History counts as loaded only once the fetch for this card has settled;
  // deriving it from the card id avoids resetting state inside the effect.
  const historyLoaded = historyCardId === card.id;
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [pin, setPin] = useState<Pin>(NO_PIN);
  const { present } = useCurrency();

  useEffect(() => {
    let live = true;
    const post = (url: string) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [card.id, ...siblings.map((sibling) => sibling.id)] }) });

    (async () => {
      try {
        const response = await post("/api/prices");
        const payload = (await response.json()) as { quotes?: Record<string, PriceQuote | null> };
        if (live) {
          setQuote(response.ok ? payload.quotes?.[card.id] ?? null : null);
          const rest: Record<string, PriceQuote | null> = {};
          for (const sibling of siblings) rest[sibling.id] = response.ok ? payload.quotes?.[sibling.id] ?? null : null;
          setSiblingQuotes(rest);
        }
      } catch {
        if (live) {
          setQuote(null);
          const rest: Record<string, PriceQuote | null> = {};
          for (const sibling of siblings) rest[sibling.id] = null;
          setSiblingQuotes(rest);
        }
      } finally {
        if (live) setLoading(false);
      }
      try {
        const response = await fetch(`/api/history?id=${encodeURIComponent(card.id)}`);
        const payload = (await response.json()) as { snapshots?: Snapshot[] };
        if (live && response.ok) setSnapshots(payload.snapshots ?? []);
      } catch {
        /* history is optional */
      } finally {
        if (live) setHistoryCardId(card.id);
      }
    })();

    post("/api/market")
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { results?: { id: string; auctions: ListingLane; buyNow: ListingLane }[] } | null) => {
        if (live && payload?.results) setLanes(payload.results);
      })
      .catch(() => undefined);

    return () => {
      live = false;
    };
  }, [card.id, siblings]);

  const own = quote?.variants ?? [];
  const variants = mergePrintings([
    { cardId: card.id, variants: own },
    ...siblings.map((sibling) => ({ cardId: sibling.id, variants: siblingQuotes[sibling.id]?.variants ?? [] })),
  ]);
  const fromLink = findPrinting(own, printing);
  const familyLoaded = siblings.every((sibling) => siblingQuotes[sibling.id] !== undefined);
  const active = resolveActive({
    finish: null,
    modifiers: [],
    variants,
    pickedKey: fromLink?.key ?? null,
    pickedCardId: card.id,
    loaded: quote !== undefined && (Boolean(fromLink) || familyLoaded),
  });
  const activeKey = active.key;
  const selected = variantFor(variants, activeKey, active.cardId) ?? null;
  const finish = finishOf(activeKey) ?? finishOf(printing);
  // The catalog row that owns the selected finish — its number is the
  // one the header shows and the live lanes query. A Holo pick on the
  // #32 Umbreon page resolves to the H30 row, so the lanes can never
  // pull a 32/144 listing into the Holo view. No finish picked yet (or
  // reverse holo, whose number is the base row's) resolves to the page's
  // own row, exactly as before.
  const activeOwner = printingOwner(card, [card, ...siblings], finish);
  const picture = shownPicture(variants, activeKey, finish, card.small, card.large, active.cardId);
  const waiting = quote === undefined || (!fromLink && !familyLoaded);
  const asking = !fromLink && (active.needsPick || (waiting && siblings.length > 0));
  const hold = active.needsPick || waiting;
  const dim = hold ? "pointer-events-none opacity-30 transition-opacity select-none" : "transition-opacity";
  // The lanes follow the selected printing's owner, not the page's base
  // row — the market fetch already covers the whole family, so this is
  // a selection, not a new fetch. No owner hit yet falls back to the
  // base row's lanes, as before.
  const marketHit = lanes?.find((entry) => entry.id === activeOwner.id) ?? lanes?.find((entry) => entry.id === card.id) ?? null;
  const auctions = marketHit?.auctions ?? emptyLane(activeOwner, "auction");
  const buyNow = marketHit?.buyNow ?? emptyLane(activeOwner, "bin");

  const marketPoints: ChartPoint[] = activeKey
    ? snapshots.flatMap((snap) => {
        const value = snap.v[activeKey]?.market;
        return value != null ? [{ label: snap.d, value }] : [];
      })
    : [];
  const cardmarketHistory: ChartPoint[] = snapshots.flatMap((snap) => {
    // Cardmarket's "-holo" averages are the reverse-holo prices, saved
    // per day as cmHolo. Snapshots from before cmHolo existed have no
    // reverse-holo point, so those days are skipped for reverse holo
    // until new snapshots accumulate; the live averages cover the gap.
    const cm = selected != null && finishOf(selected.key) === "reverse" ? (snap.cmHolo ?? null) : snap.cm;
    return cm?.avg7 != null ? [{ label: snap.d, value: cm.avg7 }] : [];
  });
  const averages = saleAverages(quote, selected);
  const averagePoints: ChartPoint[] = averages
    ? [
        ...(averages.avg30 != null ? [{ label: "30-day average", value: averages.avg30 }] : []),
        ...(averages.avg7 != null ? [{ label: "7-day average", value: averages.avg7 }] : []),
        ...(averages.avg1 != null ? [{ label: "Yesterday", value: averages.avg1 }] : []),
      ]
    : [];
  const since = snapshots[0]?.d;
  // The Cardmarket chart's points: daily history once it exists, else
  // the live averages Cardmarket reports. Shared with the empty check
  // below — a chart with no points behind it does not render at all.
  const cmPoints: ChartPoint[] = cardmarketHistory.length > 1 ? cardmarketHistory : averagePoints;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <HoldingsProvider>
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <Link href="/" className="text-sm text-[#b3a694] hover:text-[#f3ecdf]">
          ← Back to the desk
        </Link>
        {/* Hero — two columns from a phone up, so the details pack
            beside the image instead of stacking a full screen below
            it. On a phone the image column is 11rem: the card stays a
            real, legible card image (it must not eat the whole screen),
            and the name, set line and toggles take the column beside
            it. The grader chips and grade wheel need the whole row, so
            they sit full-width directly under the hero, ahead of the
            actions and facts — the grade selector is at the top, above
            the live and sold listings, as it should be. On desktop the
            image column stays 19rem and the two wrappers below are
            real columns: image + actions + facts on the left, title +
            selectors + charts + live listings on the right, so the
            right column stays full under the title instead of leaving
            a dead half-column beside the image. The wrappers are
            `contents` below lg, so on mobile their children are plain
            grid items in the same two-column flow. Layout only: no
            element is added, removed, or re-wired, and the grade
            picker still drives the sales, comp and market sections. */}
        <div className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] lg:gap-6">
          <div className="contents lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
          <aside inert={hold} className={`col-start-1 row-start-1 flex flex-col gap-4 ${dim}`}>
            {filters.condition === "raw" || filters.condition === "all" ? (
              <CardPicture src={picture} alt={card.name} finish={finish} badge={variants.length > 1} stamp={finish === "reverse" ? reverseStamp(card.setId) : ""} width={480} height={670} priority className="rounded-xl bg-[#2a241e]" />
            ) : (
              <Slab company={filters.condition} grade={filters.grade}>
                <CardPicture src={picture} alt={card.name} finish={finish} badge={variants.length > 1} stamp={finish === "reverse" ? reverseStamp(card.setId) : ""} width={480} height={670} priority className="rounded-xl bg-[#2a241e]" />
              </Slab>
            )}
            {coversEditionStamp(activeKey) ? <p className="text-center text-[10px] leading-tight text-[#b3a694]">{editionOf(activeKey) === "shadowless" ? "Shadowless" : "Unlimited"} has no Edition 1 stamp, so it’s covered on this photo.</p> : null}
            {finish === "reverse" && !picture.includes("rev-holo") ? <p className="text-center text-[10px] leading-tight text-[#b3a694]">Base card artwork shown — the reverse holo foils the card body, not the picture.</p> : null}
          </aside>

          <div inert={hold} className={`col-span-2 flex flex-col gap-4 ${dim}`}>
            <AddToCollection
              card={card}
              printing={activeKey ? printingSlug(activeKey) : null}
              initialCondition={filters.condition}
              initialGrade={filters.grade}
              initialWear={filters.wear}
              size="default"
              variant="default"
              key={`${filters.condition}-${filters.grade}-${filters.wear}-${activeKey}`}
            />
            <WishlistAlertToggles cardId={card.id} />
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 text-sm">
              {facts(card, activeOwner).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-[#b3a694]">{label}</dt>
                  <dd className="text-right text-[#f3ecdf]">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          </div>

          <div className="contents lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:flex lg:min-w-0 lg:flex-col lg:gap-5">
          <div className="col-start-2 row-start-1 flex min-w-0 flex-col gap-3 lg:gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">{card.name}</h1>
                <p className="mt-2 text-sm text-[#b3a694]">
                  {asking
                    ? `${[card.setName, releaseYear(card.releaseDate)].filter(Boolean).join(" · ")} · which printing?`
                    : `${[card.setName, releaseYear(card.releaseDate), activeOwner.printedTotal ? `${activeOwner.number}/${activeOwner.printedTotal}` : activeOwner.number].filter(Boolean).join(" · ")}${variants.length > 1 && selected ? ` · ${variantLabel(selected.key)}` : ""}`}
                </p>
              </div>
              <HoldingToggles cardId={card.id} printing={activeKey ? printingSlug(activeKey) : null} condition={filters.condition} grade={filters.grade} wear={filters.wear} labeled />
            </div>

            {asking && waiting ? (
              <div className="rounded-2xl border-2 border-[#f0d7a4] bg-[#2a2216] p-4">
                <p className="font-serif text-xl italic text-[#f3ecdf]">Which printing do you mean?</p>
                <p className="mt-1 text-xs leading-relaxed text-[#d8c9ab]">
                  Checking {[card, ...siblings].map((member) => (member.printedTotal ? `${member.number}/${member.printedTotal}` : member.number)).join(" and ")}. The price depends on which one this is.
                </p>
              </div>
            ) : null}
            {waiting && !asking ? <Skeleton className="h-4 w-44 bg-white/10" aria-label="Checking the price" /> : null}
            {variants.length > 1 ? (
              <PrintingPicker
                variants={variants}
                activeKey={activeKey}
                activeCardId={card.id}
                needsPick={active.needsPick}
                missing={null}
                stamped={Boolean(reverseStamp(card.setId))}
                worldChampionship={card.subtypes.includes("LEGEND")}
                labelFor={printingLabelFor(
                  variants,
                  new Map([card, ...siblings].map((member) => [member.id, member.number])),
                )}
                printings={
                  new Map([card, ...siblings].map((member) => [member.id, { number: member.number, printedTotal: member.printedTotal, rarity: member.rarity }]))
                }
                captionFor={(entry) => {
                  if (siblings.length === 0) return "";
                  const owner = entry.cardId === card.id ? card : siblings.find((sibling) => sibling.id === entry.cardId);
                  return owner ? (owner.printedTotal ? `${owner.number}/${owner.printedTotal}` : owner.number) : "";
                }}
                hrefFor={(entry) => cardHref(entry.cardId || card.id, printingSlug(entry.key))}
              />
            ) : null}
          </div>

          <div className={`${hold ? "hidden" : "flex"} col-span-2 flex-col gap-5`}>
            <MarketFilters filters={filters} onChange={setFilters} conditionLabel="Condition" showSource={false} />

            {filters.condition === "raw" || filters.condition === "all" ? (
              loading || !historyLoaded ? (
                <div className="grid gap-4 md:grid-cols-2">
                  <ChartSkeleton title="TCGplayer market price" />
                  <ChartSkeleton title="Cardmarket 7-day average" />
                </div>
              ) : marketPoints.length === 0 && cmPoints.length === 0 ? null : (
                <div className="grid gap-4 md:grid-cols-2">
                  {marketPoints.length > 0 ? (
                    <div className={cmPoints.length === 0 ? "md:col-span-2" : undefined}>
                      <PriceChart
                        title="TCGplayer market price"
                        currency={present(marketPoints[0]?.value ?? 0, "USD").currency}
                        points={marketPoints.map((point) => ({ ...point, value: present(point.value, "USD").amount }))}
                        empty="No price saved for this printing yet."
                        note={since ? `Saved once a day while Charsi runs, since ${quoteDate(since) ?? since}. It grows as you keep using it.` : "History starts the first time this card’s price is saved. No free source publishes older sales."}
                      />
                    </div>
                  ) : null}
                  {cmPoints.length > 0 ? (
                    <div className={marketPoints.length === 0 ? "md:col-span-2" : undefined}>
                      <PriceChart
                        title="Cardmarket 7-day average"
                        currency={present(cmPoints[0]?.value ?? 0, "EUR").currency}
                        points={cmPoints.map((point) => ({ ...point, value: present(point.value, "EUR").amount }))}
                        empty="Cardmarket has no sales average for this card."
                        note={cardmarketHistory.length > 1 ? "Saved daily by Charsi." : "Until daily history builds up, this shows the 30-day, 7-day and yesterday averages Cardmarket reports."}
                      />
                    </div>
                  ) : null}
                </div>
              )
            ) : (
              <GradedSalesPanel
                key={`${active.cardId ?? card.id}-${activeKey ?? ""}-${filters.condition}-${filters.grade}`}
                cardId={active.cardId ?? card.id}
                printSlug={activeKey ? printingSlug(activeKey) : null}
                company={filters.condition}
                grade={filters.grade}
                ebayHref={ebaySearchUrl(activeOwner, "sold", { company: filters.condition, grade: filters.grade }, finishTerm(activeKey), null, editionOf(activeKey))}
              />
            )}

            <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
              <CardMarket
                card={card}
                modifiers={[]}
                quote={quote}
                loading={loading}
                auctions={auctions}
                buyNow={buyNow}
                pin={pin}
                onPin={setPin}
                filters={filters}
                variantKey={activeKey}
                hideDetailsLink
              />
            </section>
          </div>
          </div>

          {/* The lower sections span the full width instead of staying
              locked in the right column: the old two-column layout left a
              dead void under the card image while everything stacked
              narrowly on the right. The top row keeps image + market side
              by side; the rest flows full-width below, cards a little
              wider, on mobile and desktop. */}
          <div className={`${hold ? "hidden" : "flex"} min-w-0 flex-col gap-5 lg:col-span-2`}>
            <CharsiListings cardId={card.id} printSlug={activeKey ? printingSlug(activeKey) : null} />
            {/* Recent sold prices is the RAW-scope median from the
                price_history cache — the graded panel above is the
                single sales module in a graded view, so this summary
                stays for raw/all views only and never doubles it. */}
            {filters.condition === "raw" || filters.condition === "all" ? solds : null}
            {priceHistory}
            {card.attacks.length > 0 ? (
              <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Attacks</h3>
                <ul className="flex flex-wrap gap-2 text-sm text-[#f3ecdf]">
                  {card.attacks.map((attack) => (
                    <li key={attack} className="rounded-full bg-white/[0.06] px-3 py-1">
                      {attack}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        </div>
      </main>
      </HoldingsProvider>
    </div>
  );
}
