"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, ExternalLink, Pin as PinIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GradeWheel, GraderLogo } from "@/components/grade-picker";
import { EmberIcon } from "@/components/charsi-icons";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Pressable } from "@/components/ui/ripple";
import { FeedRowSkeleton } from "@/components/skeletons";
import { FreshFirstList } from "@/components/listing-freshness";
import { useCurrency } from "@/components/currency";
import { buildFeed, COMPANIES, GRADES, type Company, type FeedRow, type FeedSource, type FeedSummary, type Filters, type SourceFilter, type WearFilter } from "@/lib/feed";
import { WEAR_LABEL, WEARS } from "@/lib/wear";
import { money } from "@/lib/format";
import { dealBandLabel } from "@/lib/market-value";
import { cardHref, printingSlug } from "@/lib/printing";
import { printKey } from "@/lib/prints";
import type { MarketValueItem } from "@/app/api/market-value/route";
import type { ListingLane, Pin, PriceQuote, PublicCard } from "@/lib/types";

const SOURCES: { id: SourceFilter; label: string }[] = [
  { id: "all", label: "All sources" },
  { id: "tcgplayer", label: "TCGplayer" },
  { id: "cardmarket", label: "Cardmarket" },
  { id: "ebay", label: "eBay" },
];

const BADGE: Record<FeedSource, string> = {
  tcgplayer: "TCGplayer",
  cardmarket: "Cardmarket",
  ebay: "eBay",
  scrydex: "Scrydex",
  pin: "Pinned",
};

const BADGE_STYLE: Record<FeedSource, string> = {
  tcgplayer: "bg-[#2f6f9f]/30 text-[#a9d6f5]",
  cardmarket: "bg-[#3f8f6a]/30 text-[#aee3c8]",
  ebay: "bg-[#c9503f]/25 text-[#f5b8ad]",
  scrydex: "bg-[#8a5a2a]/35 text-[#e8c59a]",
  pin: "bg-[#d4a574]/25 text-[#ecd0ab]",
};

function Chip({
  active,
  onClick,
  children,
  className,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Button type="button" size="xs" variant={active ? "default" : "outline"} aria-pressed={active} onClick={onClick} className={`rounded-full ${className ?? ""}`}>
      {children}
    </Button>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="mr-1 text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">{label}</span>
      {children}
    </div>
  );
}

export function ConditionControls({
  condition,
  grade,
  wear = "any",
  onChange,
  onWear,
  label = "Condition",
}: {
  condition: "all" | "raw" | Company;
  grade: string;
  wear?: WearFilter;
  onChange: (condition: "all" | "raw" | Company, grade: string) => void;
  onWear?: (wear: WearFilter) => void;
  label?: string;
}) {
  const grades = condition === "raw" || condition === "all" ? [] : GRADES[condition];
  function pick(next: "all" | "raw" | Company) {
    if (next === "all" || next === "raw") {
      onChange(next, grade);
      return;
    }
    const allowed = GRADES[next];
    onChange(next, allowed.includes(grade) ? grade : "10");
  }
  return (
    <>
      {/* The grader row is one row, always: the label sits above the
          pills on a phone, and the seven pills share the row equally
          (flex-1, no wrap), so SGC never lands alone on a second line
          — it did, at 390px, when the label sat inline and the row
          wrapped (Dan, Dec 25). On wider screens the pills size
          naturally and the label sits inline again. */}
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center">
        <span className="mr-1 text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">{label}</span>
        <div className="flex flex-nowrap items-center gap-1 max-sm:w-full">
          <Chip active={condition === "all"} onClick={() => pick("all")} className="h-8 justify-center px-1 max-sm:min-w-0 max-sm:flex-1">
            All
          </Chip>
          <Chip active={condition === "raw"} onClick={() => pick("raw")} className="h-8 justify-center px-1 max-sm:min-w-0 max-sm:flex-1">
            Raw
          </Chip>
          {COMPANIES.map((company) => (
            <Chip key={company} active={condition === company} onClick={() => pick(company)} className="h-8 justify-center px-1 max-sm:min-w-0 max-sm:flex-1">
              <GraderLogo company={company} />
            </Chip>
          ))}
        </div>
      </div>
      {condition === "raw" && onWear ? (
        <Group label="Wear">
          <Chip active={wear === "any"} onClick={() => onWear("any")}>
            Any
          </Chip>
          {WEARS.map((entry) => (
            <Chip key={entry} active={wear === entry} onClick={() => onWear(entry)}>
              {WEAR_LABEL[entry]}
            </Chip>
          ))}
        </Group>
      ) : null}
      {grades.length > 0 ? (
        <Group label="Grade">
          {/* Thumb-drag wheel: the old fifteen-chip row wrapped to two
              lines on a phone. Raw hides the wheel entirely. */}
          <GradeWheel options={grades} value={grade} onChange={(next) => onChange(condition, next)} />
        </Group>
      ) : null}
    </>
  );
}

export function MarketFilters({
  filters,
  onChange,
  conditionLabel = "All cards",
  showSource = true,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
  conditionLabel?: string;
  /** The source filter (All sources / TCGplayer / Cardmarket / eBay)
      lives on the Desk, where it filters live lanes. It does not
      belong at the top of the card page (Dan Dec 25 ~2:28pm) — the
      card page's one sales module carries the venue on each row
      instead, with tabs when more than one venue is present. */
  showSource?: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-8">
      {showSource ? (
        <Group label="Source">
          {SOURCES.map((source) => (
            <Chip key={source.id} active={filters.source === source.id} onClick={() => onChange({ ...filters, source: source.id })}>
              {source.label}
            </Chip>
          ))}
        </Group>
      ) : null}
      <ConditionControls
        label={conditionLabel}
        condition={filters.condition}
        grade={filters.grade}
        wear={filters.wear}
        onChange={(condition, grade) => onChange({ ...filters, condition, grade, wear: condition === "raw" ? filters.wear : "any" })}
        onWear={(wear) => onChange({ ...filters, condition: "raw", wear })}
      />
    </div>
  );
}

export function RowView({ row }: { row: FeedRow }) {
  const [open, setOpen] = useState(false);
  const [photoOk, setPhotoOk] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const photo = row.image && photoOk ? row.image : null;
  // A live eBay listing row: the row is a link to eBay, so its label is
  // a full upstream title ("2007 POKEMON ESPEON GOLD STAR PSA 8 POP
  // SERIES 5 16/17 ..."). Dan Dec 25: truncate it to ONE line with an
  // ellipsis so every live row stays roughly the same height and the
  // page saves real estate on a phone — the card page already names
  // the card, so the eBay title is secondary there. This reverses the
  // earlier 3-line choice (which traded uniform height for full titles).
  const isLiveEbayRow = row.source === "ebay" && !row.quiet && !row.link;
  // The full title is behind its own small affordance, not the title
  // itself: tapping the title (or anywhere else on the row) still opens
  // eBay, because the row is a link. The chevron at the end of a
  // truncated title toggles the full title inline; tap again collapses.
  // No long-press path: on mobile a long-press opens the native "open
  // in new tab" menu, so it can never reveal the title. Desktop hover
  // still gets the full title via the title attribute. The affordance
  // is seeded from the label length (a long label truncates at mobile
  // widths) and corrected on the client by measuring real overflow,
  // so it only appears when the title actually truncates — and never
  // while expanded, when the button must stay put to collapse.
  const LONG_TITLE_CHARS = 45;
  const [overflows, setOverflows] = useState(() => isLiveEbayRow && row.label.length > LONG_TITLE_CHARS);
  useEffect(() => {
    if (!isLiveEbayRow || expanded) return;
    const el = labelRef.current;
    if (!el) return;
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isLiveEbayRow, expanded, row.label]);
  const toggleExpand = (event: React.MouseEvent | React.KeyboardEvent) => {
    // The row is a link: without both of these the tap would open eBay
    // instead of expanding. The ripple never fires — the pointerdown
    // below stops before the anchor.
    event.preventDefault();
    event.stopPropagation();
    setExpanded((current) => !current);
  };
  // A link row standing in for absent listings collapses to one quiet
  // line — it is not a listing, so it must not look like a card. Below
  // sm the label and the link share the first line and the message
  // drops to a full-width second line, in full: in the desk panel's
  // ~190px column the old single line squeezed the message to "No li…".
  // At sm+ it is the same single line as before.
  if (row.quiet) {
    const inner = (
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 px-1 py-1 text-xs">
        <span className="shrink-0 font-medium text-[#d4a574]">{row.label}</span>
        {row.sub ? <span className="order-3 min-w-0 basis-full text-[#b3a694] sm:order-none sm:basis-auto sm:truncate">{row.sub}</span> : null}
        <span className="order-2 ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[#d4a574] sm:order-none">
          {row.value} <ExternalLink className="size-3 shrink-0" aria-hidden />
        </span>
      </span>
    );
    return (
      <div className="flex w-full min-w-0 items-center" data-quiet>
        {row.href ? (
          <Pressable href={row.href} className="flex min-w-0 flex-1 rounded-lg hover:bg-white/[0.06]">
            {inner}
          </Pressable>
        ) : (
          inner
        )}
      </div>
    );
  }
  // Price is the hero: large, on one line, never truncated. The sub
  // wraps in full — seller names, shipping and condition stay readable.
  // Narrow screens stack the price below the title instead of crushing
  // the title into a sliver beside it: the title gets nearly the full
  // row (badge aside), the price keeps its own right-aligned line. At
  // sm+ the row is the same three-across layout. Below sm the badge
  // also drops above the title: beside it, the badge eats a third of
  // the desk panel's ~190px row. Only live eBay titles truncate to
  // one line (see above); every other feed row keeps the 3-line /
  // 2-line clamp, because its label is short and never reaches it.
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1">
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-center text-[10px] font-medium tracking-[0.08em] whitespace-nowrap uppercase ${BADGE_STYLE[row.source]}`}>
          {row.badge ?? BADGE[row.source]}
        </span>
        <span className="min-w-0 basis-full text-left sm:flex-1">
          <span className="flex min-w-0 items-start gap-1">
            <span
              ref={labelRef}
              title={row.label}
              className={
                isLiveEbayRow
                  ? expanded
                    ? "min-w-0 flex-1 text-sm leading-snug whitespace-normal text-[#f3ecdf]"
                    : "min-w-0 flex-1 truncate text-sm leading-snug text-[#f3ecdf]"
                  : "line-clamp-3 overflow-hidden text-sm leading-snug text-[#f3ecdf] sm:line-clamp-2"
              }
            >
              {row.label}
            </span>
            {isLiveEbayRow && overflows ? (
              <span
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={expanded ? "Show less of the title" : "Show full title"}
                onClick={toggleExpand}
                onPointerDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") toggleExpand(event);
                }}
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#b3a694] hover:bg-white/10 hover:text-[#f3ecdf] focus-visible:outline-2 focus-visible:outline-[#d4a574]"
              >
                <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
              </span>
            ) : null}
          </span>
          {row.sub ? <span className="mt-0.5 block text-xs leading-snug text-[#b3a694]">{row.sub}</span> : null}
        </span>
      </span>
      <span className="shrink-0 text-right">
        {row.link ? (
          <span className="inline-flex items-center gap-1 text-sm whitespace-nowrap text-[#d4a574]">
            {row.value} <ExternalLink className="size-3.5 shrink-0" aria-hidden />
          </span>
        ) : (
          <span className="block font-serif text-xl leading-none whitespace-nowrap text-[#f3ecdf]">{row.value}</span>
        )}
        {row.when ? <span className="mt-1 block text-[11px] leading-tight whitespace-nowrap text-[#b3a694]">{row.when}</span> : null}
        {row.pctOfMarket ? (
          <span className="mt-1 block text-[11px] leading-tight whitespace-nowrap text-[#b3a694]">
            {row.pctOfMarket.band === "under" ? <EmberIcon className="mr-1 inline size-3 shrink-0 text-[#e8a04c]" label="Hot deal" /> : null}
            {dealBandLabel(row.pctOfMarket.band)} · {row.pctOfMarket.pct}% of market value · market {money(row.pctOfMarket.marketCents / 100, "USD")}
          </span>
        ) : null}
      </span>
    </>
  );
  const shell = "flex min-w-0 flex-1 flex-col gap-1 rounded-xl px-3 py-2.5 sm:flex-row sm:items-start sm:gap-3";
  return (
    <div className="flex w-full min-w-0 items-stretch gap-1 rounded-xl bg-white/[0.06]">
      {photo ? (
        <button type="button" onClick={() => setOpen(true)} className="shrink-0 self-center pl-2" aria-label={`Quick view of ${row.label}`}>
          <Image src={photo} alt="" width={80} height={112} unoptimized className="h-14 w-10 rounded-md bg-[#2a241e] object-cover" onError={() => setPhotoOk(false)} />
        </button>
      ) : null}
      {row.href ? (
        <Pressable href={row.href} className={`${shell} hover:bg-white/[0.1]`}>
          {body}
        </Pressable>
      ) : (
        <div className={shell}>{body}</div>
      )}
      {photo ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="bg-[#1c1814] sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="pr-8 font-serif text-xl leading-snug">{row.label}</DialogTitle>
              <DialogDescription>
                {[row.sub, row.value, row.when].filter(Boolean).join(" · ")}
              </DialogDescription>
            </DialogHeader>
            <Image src={photo} alt={row.label} width={800} height={800} unoptimized className="mx-auto max-h-[70vh] w-full rounded-lg bg-[#2a241e] object-contain" />
            {row.href ? (
              <a href={row.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm text-[#d4a574] hover:underline">
                Open this listing on eBay <ExternalLink className="size-3.5 shrink-0" aria-hidden />
              </a>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function productIdOf(url: string | null | undefined): number | null {
  const match = /\/product\/(\d+)/.exec(url ?? "");
  return match ? Number(match[1]) : null;
}

function Section({ title, rows, paginateStale }: { title: string; rows: FeedRow[]; paginateStale?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <section className="min-w-0">
      <h4 className="mb-1.5 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{title}</h4>
      <ul className="flex flex-col gap-1.5">
        {paginateStale ? (
          <FreshFirstList
            items={rows}
            dateOf={(row) => row.listedAt ?? null}
            renderItem={(row) => (
              <li key={row.id} className="min-w-0">
                <RowView row={row} />
              </li>
            )}
          />
        ) : (
          rows.map((row) => (
            <li key={row.id} className="min-w-0">
              <RowView row={row} />
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

/**
 * The extra-detail rows as a dense stat list, not big stacked cards
 * (Dan, Dec 25 ~11:43pm): the Cardmarket / raw-ungraded figures —
 * trend price, sold averages, lowest listing, price range — and the
 * search link-outs were each a full RowView card with a badge pill, a
 * big serif price and ~64px of height, so the "Extra detail" block ate
 * the page. Every figure stays visible — label, scope, source,
 * freshness and value, nothing behind a tap — but each row is two
 * tight lines inside one bordered list with hairline dividers: label
 * + value on the first line, source · scope · freshness on the
 * second. No photos, no measured overflow, no async values: the rows
 * render from the already-loaded feed, so nothing shifts after mount.
 * "Ended recently" uses the same list: that section only ever holds
 * these same Cardmarket sold-average rows (feed.ts sends them there
 * under the Cardmarket filter), so they get the same treatment
 * instead of staying big cards under that filter.
 */
export function CompactSection({ title, rows }: { title: string; rows: FeedRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="min-w-0">
      <h4 className="mb-1.5 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{title}</h4>
      <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-white/[0.04]">
        {rows.map((row) => (
          <li key={row.id} className="min-w-0">
            <CompactRow row={row} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function CompactRow({ row }: { row: FeedRow }) {
  // Source + scope + freshness live on the second line, every time:
  // the honesty rule is that a price figure carries its source, scope
  // and freshness as a caption, or it does not render. The badge pill
  // is gone, but its text (or the feed default for the source) is the
  // source here — so "Sold average" still reads as Cardmarket, and
  // "Marketplace search" still reads as Facebook.
  const source = row.badge ?? BADGE[row.source];
  const caption = [source, row.sub, row.when].filter(Boolean).join(" · ");
  const inner = (
    <span className="flex min-w-0 flex-1 flex-col px-3 py-1.5">
      <span className="flex min-w-0 items-baseline justify-between gap-2">
        <span title={row.label} className="min-w-0 flex-1 text-xs font-medium text-[#f3ecdf]">
          {row.label}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium whitespace-nowrap text-[#f3ecdf]">
          {row.value} {row.link ? <ExternalLink className="size-3 shrink-0 text-[#b3a694]" aria-hidden /> : null}
        </span>
      </span>
      {caption ? <span className="mt-0.5 text-[11px] leading-snug text-[#b3a694]">{caption}</span> : null}
    </span>
  );
  return row.href ? (
    <Pressable href={row.href} className="flex min-w-0 w-full hover:bg-white/[0.06]">
      {inner}
    </Pressable>
  ) : (
    <div className="flex min-w-0 w-full">{inner}</div>
  );
}

/**
 * The market answer as a stat strip, not one joined sentence. Market is
 * the hero — the number Dan looks for — largest and in the accent color,
 * labelled, with the grade it is for as a small chip. The rest are small
 * labelled stats beside it. Every number the old string carried still
 * appears; a part with no data is omitted, never invented.
 *
 * Honesty rules (Dec 22 Espeon fix): when no graded quote exists the
 * hero is "—" with the raw number cited inline, labelled raw, with its
 * date (summary.marketNote) — never a raw number under the grade chip.
 * Every price figure carries its source + scope + freshness as a caption
 * under it, or it does not render. The feed notice lives here in the
 * strip, not in a box below the feed.
 */
export function MarketStrip({ summary, notice, hideComp }: { summary: FeedSummary; notice?: string | null; hideComp?: boolean }) {
  const stats: { label: string; value: string; caption: string | null }[] = [];
  if (summary.liveRange) stats.push({ label: "Live", value: summary.liveRange, caption: "eBay · live listings" });
  if (summary.liveCount != null) stats.push({ label: "Listings", value: String(summary.liveCount), caption: null });
  if (summary.soldAvg7) stats.push({ label: "Sold avg (7d)", value: summary.soldAvg7, caption: summary.soldAvg7Note });
  // Slice 18C (§34.7): the comp estimate — Charsi's own recorded
  // sales for this card+grade. A hidden estimate shows "—" with the
  // reason, never a number; no comp data at all leaves no stat.
  // hideComp is the graded card-page view: the graded sales panel
  // above carries the comp estimate with the sales list, so the strip
  // does not show the same number a second time.
  if (!hideComp) {
    if (summary.compMarket) stats.push({ label: "Comp estimate", value: summary.compMarket, caption: summary.compMarketNote ?? null });
    else if (summary.compMarketNote) stats.push({ label: "Comp estimate", value: "—", caption: summary.compMarketNote });
  }
  const marketCaption = [summary.marketSource, summary.marketWhen].filter(Boolean).join(" · ") || null;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3" aria-label="Market summary">
      {summary.market ? (
        <div className="min-w-0 shrink-0 sm:border-r sm:border-white/10 sm:pr-6">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Market</span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[#f3ecdf]">{summary.label}</span>
          </div>
          <div className="mt-1 font-serif text-3xl leading-none text-[#d4a574]">{summary.market}</div>
          {marketCaption ? <div className="mt-1 text-[11px] leading-tight text-[#b3a694]">{marketCaption}</div> : null}
        </div>
      ) : summary.marketNote ? (
        // The no-graded-quote note is the widest thing in the strip: at
        // its old max-w-xs (320px) with shrink-0 it pinned the strip to
        // 320px, which is wider than the desk panel's ~224px column at
        // 390px — the whole page went 474px wide and every row clipped
        // on both edges. Below sm the block takes the full row and the
        // note wraps inside it; sm+ keeps the old capped width.
        <div className="w-full min-w-0 sm:w-auto sm:border-r sm:border-white/10 sm:pr-6">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Market</span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[#f3ecdf]">{summary.label}</span>
          </div>
          <div className="mt-1 font-serif text-3xl leading-none text-[#d4a574]">—</div>
          <div className="mt-1 max-w-full text-[11px] leading-snug text-[#b3a694] sm:max-w-xs">{summary.marketNote}</div>
        </div>
      ) : (
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[#f3ecdf]">{summary.label}</span>
      )}
      {stats.map((stat) => (
        <div key={stat.label} className="min-w-0">
          <div className="text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">{stat.label}</div>
          <div className="mt-0.5 text-base font-medium whitespace-nowrap text-[#f3ecdf]">{stat.value}</div>
          {stat.caption ? <div className="mt-0.5 text-[11px] leading-tight whitespace-nowrap text-[#b3a694]">{stat.caption}</div> : null}
        </div>
      ))}
      {notice ? <p className="w-full text-xs leading-relaxed text-[#b3a694]">{notice}</p> : null}
    </div>
  );
}

function PinEditor({ pin, onPin }: { pin: Pin; onPin: (pin: Pin) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setOpen(true)}>
        <PinIcon className="size-4 shrink-0" aria-hidden />
        {pin.price.trim() ? "Edit your pin" : "Pin a price you saw"}
      </Button>
    );
  }
  return (
    <div className="rounded-xl bg-white/[0.06] p-3">
      <div className="flex flex-wrap gap-1.5">
        {(["facebook", "discord", "other"] as const).map((source) => (
          <Chip key={source} active={pin.source === source} onClick={() => onPin({ ...pin, source })}>
            {source === "facebook" ? "Facebook" : source === "discord" ? "Discord" : "Other"}
          </Chip>
        ))}
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <Input value={pin.price} onChange={(event) => onPin({ ...pin, price: event.target.value.slice(0, 40) })} placeholder="Asking price" aria-label="Asking price" />
        <Input value={pin.note} onChange={(event) => onPin({ ...pin, note: event.target.value.slice(0, 80) })} placeholder="What they said" aria-label="What they said" />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="text-[11px] text-[#b3a694]">Typed by hand and cleared on reload. Public trade posts are on the Trades page.</p>
        <Button type="button" size="sm" variant="secondary" className="gap-1.5" onClick={() => setOpen(false)}>
          <Check className="size-4 shrink-0" aria-hidden />
          Done
        </Button>
      </div>
    </div>
  );
}

export function CardMarket({
  card,
  modifiers,
  quote,
  loading,
  auctions,
  buyNow,
  pin,
  onPin,
  filters,
  variantKey,
  hideDetailsLink,
}: {
  card: PublicCard;
  modifiers: string[];
  quote: PriceQuote | null | undefined;
  loading: boolean;
  auctions: ListingLane;
  buyNow: ListingLane;
  pin: Pin;
  onPin: (pin: Pin) => void;
  filters: Filters;
  variantKey: string | null;
  hideDetailsLink?: boolean;
}) {
  const [showMore, setShowMore] = useState(false);
  const { format } = useCurrency();
  const laneKey = `${card.id}:${variantKey ?? ""}:${filters.condition}:${filters.grade}:${filters.wear}`;
  const [filtered, setFiltered] = useState<{ key: string; auctions: ListingLane; buyNow: ListingLane } | null>(null);
  const wear = filters.condition === "raw" && filters.wear !== "any" ? filters.wear : "NM";
  const productUrl = quote?.variants.find((entry) => entry.key === variantKey)?.productUrl ?? quote?.productUrl;
  const productId = productIdOf(productUrl);
  const askKey = `${productId ?? ""}:${variantKey ?? ""}:${wear}`;
  const [askState, setAskState] = useState<{ key: string; amount: number | null } | null>(null);
  const needsAsk = filters.condition === "raw" && filters.wear !== "any" && filters.wear !== "NM" && productId != null;

  useEffect(() => {
    if (!needsAsk || productId == null) return;
    let live = true;
    fetch("/api/asks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ productId, name: card.name, setName: card.setName, number: card.number, printing: variantKey, wear }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { amount?: number | null } | null) => {
        if (live) setAskState({ key: askKey, amount: typeof payload?.amount === "number" ? payload.amount : null });
      })
      .catch(() => {
        if (live) setAskState({ key: askKey, amount: null });
      });
    return () => {
      live = false;
    };
  }, [needsAsk, productId, card.name, card.setName, card.number, variantKey, wear, askKey]);

  useEffect(() => {
    let live = true;
    const grade = filters.condition === "raw" ? "raw" : filters.condition === "all" ? null : { company: filters.condition, grade: filters.grade };
    const askedWear = filters.condition === "raw" && filters.wear !== "any" ? filters.wear : null;
    fetch("/api/market", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cards: [{ id: card.id, printing: variantKey, grade, wear: askedWear }] }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { results?: { auctions?: ListingLane; buyNow?: ListingLane }[] } | null) => {
        const hit = payload?.results?.[0];
        if (live && hit?.auctions && hit.buyNow) setFiltered({ key: laneKey, auctions: hit.auctions, buyNow: hit.buyNow });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [card.id, variantKey, laneKey, filters.condition, filters.grade, filters.wear]);

  const ask = !needsAsk ? null : askState?.key === askKey ? askState.amount : undefined;
  const matched = filtered?.key === laneKey ? filtered : null;
  const waiting = !matched;
  const holdLane = (lane: ListingLane): ListingLane => ({ ...lane, status: "empty", listings: [], notice: "Checking eBay for this card." });
  const auctionsForFeed = waiting ? holdLane(auctions) : matched ? matched.auctions : auctions;
  const buyNowForFeed = waiting ? holdLane(buyNow) : matched ? matched.buyNow : buyNow;
  // Slice 18C (§34.7): the comp estimate for the active view — one
  // batched read of stored sales, refetched when the view (grade /
  // printing) changes. "All" has no single grade scope, so it gets no
  // comp and no % — a % against a blended scope would break the
  // exact-card+grade rule. The scope is derived during render, so the
  // "all" case never sets state in the effect.
  const compScope = filters.condition === "raw" ? "raw" : filters.condition === "all" ? null : `${filters.condition}-${filters.grade}`;
  const [comp, setComp] = useState<{ medianCents: number | null; estimateHidden: boolean; saleCount: number; thinMarket: boolean } | null>(null);
  useEffect(() => {
    if (!compScope) return;
    const scope = compScope;
    let live = true;
    fetch("/api/market-value", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: [{ printKey: printKey(card.id, variantKey ? printingSlug(variantKey) : "normal"), scope }] }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { values?: MarketValueItem[] } | null) => {
        if (!live) return;
        const hit = payload?.values?.[0];
        setComp(hit ? { medianCents: hit.medianCents, estimateHidden: hit.estimateHidden, saleCount: hit.saleCount, thinMarket: hit.thinMarket } : null);
      })
      .catch(() => {
        if (live) setComp(null);
      });
    return () => {
      live = false;
    };
  }, [card.id, variantKey, compScope]);
  const feed = useMemo(
    () => buildFeed({ card, modifiers, quote, variantKey, auctions: auctionsForFeed, buyNow: buyNowForFeed, pin, filters, format, ask, comp: compScope ? comp : null }),
    [card, modifiers, quote, variantKey, auctionsForFeed, buyNowForFeed, pin, filters, format, ask, comp, compScope],
  );


  if (quote === undefined && loading) {
    return (
      <div className="mt-4 flex flex-col gap-1.5" aria-busy="true" aria-label="Loading prices">
        {Array.from({ length: 5 }, (_, index) => (
          <FeedRowSkeleton key={index} />
        ))}
      </div>
    );
  }

  return (
    <div className="mt-4 flex flex-col gap-4">
      {needsAsk && ask === undefined ? <FeedRowSkeleton label="Loading condition price" /> : null}
      {feed.summary ? (
        <MarketStrip summary={feed.summary} notice={feed.notice} hideComp={filters.condition !== "raw" && filters.condition !== "all"} />
      ) : feed.notice ? (
        <p className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-xs leading-relaxed text-[#b3a694]">{feed.notice}</p>
      ) : null}
      {/* One column, full card width, Live now first: the old two-column
          lanes split a half-width card again, leaving each lane about a
          quarter of the page and truncating every row. In a graded view
          the sales live in the graded panel above — the comp estimate
          with the full recorded list — so "Ended recently" (eBay
          link-outs) and "Reference prices" (feed numbers the panel and
          the charts already carry) do not render there. In raw/all
          views there is no graded panel, so "Ended recently" stays as
          the only per-sale evidence. */}
      <div className="flex min-w-0 flex-col gap-5">
        <Section title="Live now" rows={feed.live} paginateStale />
        {filters.condition === "raw" || filters.condition === "all" ? <CompactSection title="Ended recently" rows={feed.ended} /> : null}
      </div>
      {!hideDetailsLink ? (
        <div>
          <Pressable sameTab href={cardHref(card.id, variantKey ? printingSlug(variantKey) : null)} className="inline-flex items-center rounded-full border border-white/15 px-3 py-1.5 text-xs text-[#f3ecdf] hover:bg-white/10">
            Open card page
          </Pressable>
        </div>
      ) : null}
      {feed.empty ? <p className="rounded-xl bg-white/[0.06] px-3 py-3 text-sm text-[#b3a694]">{feed.empty}</p> : null}
      {feed.more.length > 0 ? (
        <div>
          <Button type="button" size="sm" variant="outline" className="gap-1.5" aria-expanded={showMore} onClick={() => setShowMore((value) => !value)}>
            {showMore ? <ChevronUp className="size-4 shrink-0" aria-hidden /> : <ChevronDown className="size-4 shrink-0" aria-hidden />}
            {showMore ? "Hide extra detail" : `Extra detail (${feed.more.length})`}
          </Button>
          {showMore ? (
            <div className="mt-2">
              <CompactSection title="More" rows={feed.more} />
            </div>
          ) : null}
        </div>
      ) : null}
      {(filters.condition === "raw" || filters.condition === "all") && filters.source === "all" ? <PinEditor pin={pin} onPin={onPin} /> : null}
    </div>
  );
}
