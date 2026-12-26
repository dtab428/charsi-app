"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Board, typedView, type DeskItem, type View, type ZoomShot } from "@/components/board";
import { CardPicture } from "@/components/card-picture";
import { DeskLineGutter, GUTTER_LINE_HEIGHT_PX, lineMatchStates, lineRowClass, lineShowsMatchMark, lineTextClass, pickStillApplies, type LinePick } from "@/components/desk-line-gutter";
import { HoldingsProvider } from "@/components/holding-toggles";
import { SearchSuggest, caretLineTopPx, dropdownAboveTopPx, dropdownAnchorTopPx, type SearchPick } from "@/components/search-suggest";
import { Button } from "@/components/ui/button";
import { Check, Copy, Download, ImagePlus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DeskRowSkeleton } from "@/components/skeletons";
import { Textarea } from "@/components/ui/textarea";
import { SiteHeader } from "@/components/account-menu";
import { MarketFilters } from "@/components/market";
import { COMPANIES, DEFAULT_FILTERS, GRADES, type Filters } from "@/lib/feed";
import { marketHasLiveListings, quoteSourceLine } from "@/lib/desk-summary";
import { asWear, isWear } from "@/lib/wear";
import { keptAfterChoice, marketAmount, mergePrintings, printingFamily, printingOwner, resolveActive, shownPicture, variantFor } from "@/lib/facts";
import { printingSlug } from "@/lib/printing";
import { deskShareFrom, deskShareHref, EMPTY_LINE, type DeskShare, type FilterShare, type LineShare } from "@/lib/share";
import { withSharedCard, withSharedPrinting } from "@/lib/share-pick";
import { useCurrency } from "@/components/currency";
import { fileSlug, finishOf, reverseStamp, variantLabel } from "@/lib/format";
import { oneCardPerLine } from "@/lib/parse";
import { SAMPLE_LIST } from "@/lib/games";
import { cardBands } from "@/lib/photo-bands";
import { copyBlob, downloadBlob, firstCardBlob } from "@/lib/pictures";
import { renderSheet } from "@/lib/sheet";
import type { ListingLane, Pin, PriceQuote, PublicCard, ResolveItem } from "@/lib/types";

const STORAGE = "charsi.desk.v1";

type Saved = {
  text?: string;
  title?: string;
  filters?: Filters;
  columns?: 1 | 2;
};

function validFilters(value: Filters | undefined): Filters {
  if (!value) return DEFAULT_FILTERS;
  // No top source selector anymore (Dan Dec 25 ~11:38pm): the Desk
  // always prices from all sources, so a restored or shared filter
  // is normalized to "all" here — a stale save carrying tcgplayer /
  // cardmarket / ebay must not leave the Desk filtered with no
  // visible control to undo it. The per-card market sections still
  // carry the venue on every row.
  const source = "all" as Filters["source"];
  const condition = value.condition === "all" || value.condition === "raw" || COMPANIES.includes(value.condition) ? value.condition : "all";
  const grade = typeof value.grade === "string" && value.grade.length <= 4 ? value.grade : "10";
  const wear = value.wear === "any" || isWear(value.wear) ? value.wear : "any";
  return { source, condition, grade, wear: condition === "raw" ? wear : "any" };
}

function filtersFromShare(shared: FilterShare, lines: LineShare[] = []): Filters {
  const company = COMPANIES.find((entry) => entry === shared.condition?.toUpperCase());
  const gradedDesk = lines.some((line) => !line.removed && line.card) && lines.filter((line) => !line.removed && line.card).every((line) => line.condition && line.condition.toLowerCase() !== "raw" && line.condition.toLowerCase() !== "all");
  const condition = company ? company : !gradedDesk && (shared.condition?.toLowerCase() === "raw" || shared.wear) ? "raw" : "all";
  const wear = condition === "raw" && !gradedDesk && shared.wear && isWear(shared.wear) ? asWear(shared.wear) : "any";
  // A shared link may still carry src=tcgplayer (or cardmarket /
  // ebay) from before the top selector was removed; validFilters
  // drops it to "all" — the Desk no longer has a source picker, so
  // a shared source must not silently filter the market sections.
  return validFilters({
    source: (shared.source ?? "all") as Filters["source"],
    condition,
    grade: company && shared.grade ? shared.grade : DEFAULT_FILTERS.grade,
    wear,
  });
}

function viewFromShare(line: LineShare): View | null {
  if (!line.condition) return null;
  if (line.condition.toLowerCase() === "raw") return { condition: "raw", grade: DEFAULT_FILTERS.grade, wear: line.wear && isWear(line.wear) ? asWear(line.wear) : "any" };
  if (line.condition.toLowerCase() === "all") return { condition: "all", grade: DEFAULT_FILTERS.grade, wear: "any" };
  const company = COMPANIES.find((entry) => entry === line.condition?.toUpperCase());
  if (!company) return null;
  const grade = line.grade && GRADES[company].includes(line.grade) ? line.grade : "10";
  return { condition: company, grade, wear: "NM" };
}

function shareOfFilters(filters: Filters): Partial<FilterShare> {
  return {
    source: filters.source === "all" ? null : filters.source,
    condition: filters.condition,
    grade: filters.grade,
    wear: filters.condition === "raw" && filters.wear !== "any" && filters.wear !== "NM" ? filters.wear : null,
  };
}

function shareOfLines(items: DeskItem[], slots: number): LineShare[] {
  const lines: LineShare[] = Array.from({ length: slots }, () => ({ ...EMPTY_LINE, removed: true }));
  for (const item of items) {
    if (item.slot < 0 || item.slot >= slots) continue;
    lines[item.slot] = {
      removed: false,
      card: item.card?.id ?? null,
      printing: item.picked ? printingSlug(item.picked) : null,
      condition: item.view?.condition ?? null,
      grade: item.view && item.view.condition !== "raw" && item.view.condition !== "all" ? item.view.grade : null,
      wear: item.view?.condition === "raw" && item.view.wear !== "NM" && item.view.wear !== "any" ? item.view.wear : null,
      off: Boolean(item.card) && !item.included,
    };
  }
  return lines;
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/**
 * One desk-nav thumbnail, with the same resilience as the card panels.
 * The old nav used a bare `<img src={card.small}>`: any direct load
 * failure (a blocked hotlink, a hiccup on the image host) showed a broken
 * icon in every slot, while the panels survived through CardPicture's
 * fallback chain. This tries the direct URL, then the same-origin
 * /api/image proxy (which works live — verified 200), then the large
 * image and its proxy, and finally the name tile. A dead URL can never
 * show a broken icon again.
 */
export function DeskThumb({ card }: { card: PublicCard }) {
  const [step, setStep] = useState(0);
  const chain: string[] = [];
  for (const base of [card.small, card.large]) {
    if (!base) continue;
    if (!chain.includes(base)) chain.push(base);
    const proxied = `/api/image?src=${encodeURIComponent(base)}`;
    if (!chain.includes(proxied)) chain.push(proxied);
  }
  if (chain.length === 0 || step >= chain.length) {
    return (
      <span className="flex h-[50px] w-[36px] items-center justify-center bg-[#2a241d] px-1 text-center text-[9px] leading-tight text-[#b3a694]">
        {card.name}
      </span>
    );
  }
  return <img src={chain[step]} alt="" width={36} height={50} loading="lazy" className="h-[50px] w-[36px] object-cover" onError={() => setStep((current) => current + 1)} />;
}

/**
 * The thumbnail strip. It must stay pinned below the site header while
 * the board scrolls — that is the whole point of it (Dec 15 ask).
 *
 * What broke it in the round-2 live check (Dec 21): the offset assumed
 * the header is one row (~61px) at every width. Below lg the header's
 * pills wrap to two rows (~144px tall), so a top-16 bar slid underneath
 * the taller header and vanished behind it — confirmed in the check's
 * narrow-viewport screenshot, where a scrolled card sits directly under
 * the header with no strip in sight. The offset is responsive now:
 * top-36 clears the wrapped header, top-16 clears the single-row header
 * at lg+. Two more fragilities were removed at the same time: the bar is
 * no longer a flex item (its section is a plain block stack), and the
 * horizontal scroll lives on an inner wrapper, so the sticky element
 * itself has visible overflow.
 *
 * Round 4 (Dec 22): top-36 was still a guess, and the wrong one — at
 * ~390px the header wraps to THREE rows of pills under the logo
 * (~180px+ tall, more when signed in), so the bar still slid under it
 * on Dan's phone. The offset is no longer hard-coded at all below lg:
 * SiteHeader measures its real height and publishes it as
 * --site-header-height (lib/header-height.ts), and the bar sticks at
 * exactly that height. The 9rem fallback is the pre-measure value only.
 * At lg+ the header is a single row, so top-16 stays as-is and desktop
 * behavior does not change.
 *
 * Round 4 follow-up (Dec 22 evening): re-audit found the measured
 * offset sound — the signed-in header is actually 4px SHORTER (175px
 * vs 179px at 390px) and ResizeObserver re-measures when the session
 * resolves — but the pre-measure fallback had two holes: 9rem (144px)
 * is shorter than the three-row header, and useEffect measured after
 * first paint. The fallback is now width-aware (12rem at 480px and
 * under, in globals.css) and SiteHeader measures in useLayoutEffect,
 * before first paint. Verified live at 320–1280px, signed out and in.
 *
 * Round 5 (Dec 25, Dan on desktop): the strip got stuck under the
 * header on desktop — the same failure, the other viewport. The
 * "single-row header at lg+" the lg:top-16 override assumed is gone:
 * the desktop header cluster (currency, bell, messages, seven pills,
 * avatar + sign out) is ~1380px wide against a 1200px-capped
 * container, so the header wraps to two rows (~101px: py-3 + two
 * 32px rows + gap) at every desktop width, and top-16 (64px) slid
 * the strip ~37px under it (header z-30 over nav z-20). The override
 * is gone: the strip now sticks at the measured height at EVERY
 * width, desktop included. The card jump anchors' lg:scroll-mt-36
 * went with it — it was tuned for the strip sitting at 64px, and
 * with the strip at the measured height the same measured formula
 * clears it. No z-index change: with the correct offset the strip
 * never overlaps the header, and z-20 already keeps it above the
 * page content.
 */
export function DeskNav({ items, activeKey = null }: { items: { key: string; card: PublicCard | null }[]; activeKey?: string | null }) {
  const stripRef = useRef<HTMLDivElement>(null);
  // Scroll-spy (Dec 25): the active thumbnail follows the card in view.
  // When the active card changes, keep its thumbnail visible in the
  // strip — horizontal scroll of the strip only, never the page.
  useEffect(() => {
    if (!activeKey) return;
    const strip = stripRef.current;
    const button = strip?.querySelector<HTMLButtonElement>(`[data-nav-key="${CSS.escape(activeKey)}"]`);
    if (!strip || !button) return;
    const left = button.offsetLeft;
    const right = left + button.offsetWidth;
    if (left < strip.scrollLeft || right > strip.scrollLeft + strip.clientWidth) {
      strip.scrollTo({ left: left - strip.clientWidth / 2 + button.offsetWidth / 2, behavior: "smooth" });
    }
  }, [activeKey]);
  return (
    <nav aria-label="Cards on the desk" className="sticky top-[var(--site-header-height,9rem)] z-20 -mx-1 rounded-2xl border border-white/10 bg-[#1c1814]/95 px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.35)] backdrop-blur">
      <div ref={stripRef} className="overflow-x-auto">
        <ul className="flex items-center gap-2">
          {items.map((item) => {
            const card = item.card;
            if (!card) return null;
            const active = item.key === activeKey;
            return (
              // The li carries a solid tile behind the active thumbnail
              // (Dec 25, Dan on phone: the gold ring was barely visible
              // and clashed with the yellow borders of the card art
              // itself). The tile is sky blue — a color that never
              // appears on a card border — and every li reserves the
              // same padding, so switching active never moves a
              // thumbnail. Exactly one item is ever active (the
              // scroll-spy sets a single activeNavKey).
              <li key={item.key} className={`shrink-0 rounded-none p-1 transition-colors duration-150 ${active ? "bg-[#5ec8f2]" : "bg-transparent"}`}>
                <button
                  type="button"
                  title={`${card.name} · ${card.setName} ${card.number}`}
                  aria-label={`Jump to ${card.name}`}
                  aria-current={active ? "true" : undefined}
                  data-nav-key={item.key}
                  onClick={() => document.getElementById(`desk-card-${item.key}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  className={`block overflow-hidden rounded-none border-2 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#efe6d4] ${active ? "scale-110 border-[#14110e] shadow-[0_6px_16px_rgba(0,0,0,0.55)]" : "border-white/15 hover:border-white/40"}`}
                >
                  <DeskThumb key={card.id} card={card} />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}

export function Desk() {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  // The line under the caret — the autocomplete only ever completes
  // this line, so a multi-line list keeps working line by line.
  const caretLine = (() => {
    const start = text.lastIndexOf("\n", caret - 1) + 1;
    const end = text.indexOf("\n", caret);
    return { line: text.slice(start, end === -1 ? undefined : end), start, end: end === -1 ? text.length : end };
  })();
  function replaceCurrentLine(next: string, pick?: SearchPick) {
    // The pick is recorded against this line index for the match gutter
    // (pre-pull source). A pick only counts while its line still names
    // that card's number — see lineMatchStates.
    if (pick) {
      const slot = text.slice(0, caretLine.start).split("\n").length - 1;
      setLinePicks((current) => ({ ...current, [slot]: pick }));
    }
    const joined = `${text.slice(0, caretLine.start)}${next}${text.slice(caretLine.end)}`;
    setText(joined);
    const at = caretLine.start + next.length;
    setCaret(at);
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(at, at);
    });
  }
  // Picks the dropdown recorded, keyed by line index at pick time.
  const [linePicks, setLinePicks] = useState<Record<number, LinePick>>({});
  // The gutter's scrolling column — the textarea's scroll sets its
  // transform, so each thumbnail stays on its own line.
  const gutterInnerRef = useRef<HTMLDivElement | null>(null);
  // Measured visual heights of the textarea's logical lines (Dec 25,
  // Dan on phone: the suggestion drawer anchored to the bottom of the
  // whole box, far from the caret line after lines were deleted, and a
  // long line ran off the edge unwrapped). A hidden mirror of the
  // textarea — same width, same text classes, one div per logical
  // line — is measured after every change, and the drawer anchors to
  // the caret line's measured top. The mirror is invisible and never
  // focusable; it only ever measures.
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  // The overlay's scrolling inner column — the textarea's scroll sets
  // its transform, exactly like the gutter, so the overlaid line text
  // stays on its own line.
  const overlayInnerRef = useRef<HTMLDivElement | null>(null);
  const [lineHeights, setLineHeights] = useState<number[]>([]);
  const [boxScrollTop, setBoxScrollTop] = useState(0);
  useLayoutEffect(() => {
    const mirror = mirrorRef.current;
    if (!mirror) return;
    setLineHeights(Array.from(mirror.children).map((child) => (child as HTMLElement).offsetHeight || GUTTER_LINE_HEIGHT_PX));
  }, [text]);
  useEffect(() => {
    const el = textRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const mirror = mirrorRef.current;
      if (!mirror) return;
      setLineHeights(Array.from(mirror.children).map((child) => (child as HTMLElement).offsetHeight || GUTTER_LINE_HEIGHT_PX));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const [title, setTitle] = useState("");
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [columns, setColumns] = useState<1 | 2>(1);
  const [items, setItems] = useState<DeskItem[]>([]);
  const [pulling, setPulling] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotes, setQuotes] = useState<Record<string, PriceQuote | null>>({});
  const [quoteSource, setQuoteSource] = useState<string>("");
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [lanes, setLanes] = useState<Record<string, { auctions: ListingLane; buyNow: ListingLane }>>({});
  const [ebayOn, setEbayOn] = useState<boolean | null>(null);
  // Whether the last market payload actually returned a live lane.
  // Null until the first market response: configured alone is not
  // liveness, so the summary must not claim live lanes before (or
  // without) one.
  const [ebayLive, setEbayLive] = useState<boolean | null>(null);
  const [ebaySandbox, setEbaySandbox] = useState(false);
  const [pulled, setPulled] = useState<{ q: string; slots: number } | null>(null);
  const [pins, setPins] = useState<Record<string, Pin>>({});
  // Scroll-spy: the key of the card currently under the sticky strip.
  const [activeNavKey, setActiveNavKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState<ZoomShot | null>(null);
  const { format } = useCurrency();
  const [sheeting, setSheeting] = useState(false);
  const [reading, setReading] = useState(0);
  const [over, setOver] = useState(false);
  const dragDepth = useRef(0);
  const photosRef = useRef<HTMLInputElement>(null);
  const linked = useRef<DeskShare | null>(null);
  const restoring = useRef<Map<number, string> | null>(null);

  useEffect(() => {
    const opened = deskShareFrom(window.location.search);
    linked.current = opened;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE) ?? "null") as Saved | null;
      if (saved) {
        // Browser storage is read after hydration so the server render stays empty.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setTitle(saved.title ?? "");
        setColumns(saved.columns === 2 ? 2 : 1);
      }
      setFilters(opened ? filtersFromShare(opened.filters, opened.lines) : validFilters(saved?.filters));
      // A restored list comes back one card per line (Dec 25, Dan on
      // phone: a saved list restored as one long comma string and ran
      // off the right edge). The save itself is newline-joined, but an
      // older save — or a shared link — can still carry commas, so the
      // restore normalizes either way. The textarea wraps too, so a
      // long line can never run off the edge again.
      const opening = oneCardPerLine(opened?.q || saved?.text || "");
      if (opening.trim()) {
        setText(opening);
        void pull(opening, Boolean(opened));
      }
    } catch {
      localStorage.removeItem(STORAGE);
    }
    // The saved list, or the shared address, is restored once, when the desk opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const waiting = restoring.current;
    if (!waiting) return;
    let changed = false;
    const next = items.map((item) => {
      const printing = waiting.get(item.slot);
      if (!printing) return item;
      const applied = withSharedPrinting(item, printing, quotes);
      if (!applied.done) return item;
      waiting.delete(item.slot);
      if (applied.item !== item) changed = true;
      return applied.item;
    });
    for (const slot of [...waiting.keys()]) if (!items.some((item) => item.slot === slot)) waiting.delete(slot);
    if (waiting.size === 0) restoring.current = null;
    if (changed) setItems(next);
  }, [quotes, items]);

  useEffect(() => {
    if (!pulled || restoring.current) return;
    const href = deskShareHref(pulled.q, shareOfLines(items, pulled.slots), shareOfFilters(filters));
    if (`${window.location.pathname}${window.location.search}` !== href) window.history.replaceState(null, "", href);
  }, [pulled, items, filters, quotes]);

  useEffect(() => {
    const payload: Saved = { text, title, filters, columns };
    localStorage.setItem(STORAGE, JSON.stringify(payload));
  }, [text, title, filters, columns]);

  // Scroll-spy for the sticky thumbnail strip (Dec 25): the thumbnail of
  // the card currently under the strip gets the gold ring, so Dan can see
  // which section he is in on a long desk. The active card is the last
  // one (in document order) whose top has passed under the strip; at the
  // very bottom of the page it is the last card. Only one is ever active.
  // The spy only reads positions — it never scrolls the page, so it can
  // not fight the jump-to-card clicks (which do scroll, and the spy then
  // follows them). Re-runs when the list, quotes, or lanes change,
  // because each of those moves card tops.
  useEffect(() => {
    const keys = items.filter((item) => item.card).map((item) => item.key);
    if (keys.length === 0) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const nav = document.querySelector('nav[aria-label="Cards on the desk"]');
      const anchor = (nav?.getBoundingClientRect().bottom ?? 0) + 16;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let next = keys[0];
      if (atBottom) {
        next = keys[keys.length - 1];
      } else {
        for (const key of keys) {
          const el = document.getElementById(`desk-card-${key}`);
          if (!el) continue;
          if (el.getBoundingClientRect().top <= anchor) next = key;
          else break;
        }
      }
      setActiveNavKey((current) => (current === next ? current : next));
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [items, quotes, lanes]);

  async function loadPrices(ids: string[]) {
    if (ids.length === 0) return;
    setLoadingQuotes(true);
    try {
      const response = await fetch("/api/prices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const payload = await readJson<{ source?: string; quotes?: Record<string, PriceQuote | null>; error?: string }>(response);
      if (!response.ok) {
        setQuotes((current) => {
          const next = { ...current };
          for (const id of ids) if (next[id] === undefined) next[id] = null;
          return next;
        });
        setQuoteSource("Quotes didn’t refresh. The market links still open.");
        return;
      }
      setQuotes((current) => ({ ...current, ...(payload.quotes ?? {}) }));
      setQuoteSource(quoteSourceLine(payload.source));
    } catch {
      setQuotes((current) => {
        const next = { ...current };
        for (const id of ids) if (next[id] === undefined) next[id] = null;
        return next;
      });
      setQuoteSource("Quotes didn’t refresh. The market links still open.");
    } finally {
      setLoadingQuotes(false);
    }
  }

  async function loadMarket(ids: string[]) {
    if (ids.length === 0) return;
    setEbayLive(null);
    try {
      const response = await fetch("/api/market", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: ids.slice(0, 24) }),
      });
      if (!response.ok) {
        setEbayOn(false);
        return;
      }
      const payload = await readJson<{ configured: boolean; sandbox?: boolean; results: { id: string; auctions: ListingLane; buyNow: ListingLane }[] }>(response);
      setEbayOn(payload.configured);
      setEbaySandbox(Boolean(payload.sandbox));
      setEbayLive(marketHasLiveListings(payload.results));
      setLanes((current) => {
        const next = { ...current };
        for (const result of payload.results ?? []) next[result.id] = { auctions: result.auctions, buyNow: result.buyNow };
        return next;
      });
    } catch {
      setEbayOn(false);
      setEbayLive(null);
    }
  }

  async function addPhotos(list: File[]) {
    const images = list.filter((file) => /^image\/(jpeg|png|webp|gif)$/.test(file.type)).slice(0, 12);
    if (images.length === 0) {
      toast.error("Drop a JPEG, PNG, or WebP of the card front.");
      return;
    }
    if (list.length > images.length) toast("A few of those files weren’t pictures, so they were skipped.");
    setReading((count) => count + images.length);
    let cursor = 0;
    const next = async () => {
      const file = images[cursor];
      cursor += 1;
      if (!file) return;
      try {
        const bands = await cardBands(file);
        const body = new FormData();
        body.set("name", bands.name, "name.jpg");
        body.set("number", bands.number, "number.jpg");
        const response = await fetch("/api/identify", { method: "POST", body });
        const payload = await readJson<{ line?: string; item?: ResolveItem; error?: string }>(response);
        if (!response.ok || !payload.item) {
          toast.error(payload.error ?? "That photo didn’t read.");
        } else {
          const item = payload.item;
          setItems((current) => {
            if (current.length >= 80) return current;
            const notes = [...item.notes];
            if (bands.spread) notes.push("This picture isn’t a single card front, so the read may have mixed several cards. Split them into one photo each if the line looks wrong.");
            if (item.card && current.some((entry) => entry.card?.id === item.card?.id)) notes.push("This card is already on the desk. It stays as its own line.");
            return [...current, { ...item, notes, key: crypto.randomUUID(), slot: -1, included: Boolean(item.card), picked: null, view: null }];
          });
          if (payload.line) {
            setText((current) => (current.trim() ? `${current.trim()}\n${payload.line}` : payload.line ?? ""));
          }
          if (item.card) {
            const ids = printingFamily(item.card, item.alternatives).map((card) => card.id);
            void loadPrices(ids);
            void loadMarket(ids);
          }
        }
      } catch {
        toast.error("That photo didn’t read.");
      } finally {
        setReading((count) => Math.max(0, count - 1));
        await next();
      }
    };
    await Promise.all([next(), next()]);
  }

  async function pull(list = text, keepShare = false) {
    if (!list.trim() || pulling) return;
    setPulling(true);
    setError(null);
    try {
      // A dropdown pick is final: the pull keeps the card the user
      // chose for a line (see LockedPick in resolve.ts) — it never
      // re-resolves a picked line to a different card. Only lines that
      // still name their pick are locked, so an edited line resolves
      // fresh instead of holding a stale card.
      const pullLines = list.split("\n");
      const locked: Record<number, { cardId: string; finish: LinePick["finish"] }> = {};
      for (const [slot, pick] of Object.entries(linePicks)) {
        const line = pullLines[Number(slot)] ?? "";
        if (pickStillApplies(line, pick)) locked[Number(slot)] = { cardId: pick.cardId, finish: pick.finish };
      }
      const response = await fetch("/api/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: list, game: "pokemon", locked }),
      });
      const payload = await readJson<{ items?: ResolveItem[]; error?: string }>(response);
      if (!response.ok || !payload.items) {
        setError(payload.error ?? "The catalog didn’t answer.");
        return;
      }
      const shared = keepShare && linked.current?.q === list.trim() ? linked.current : null;
      const waiting = new Map<number, string>();
      const next: DeskItem[] = payload.items.map((item, slot) => {
        const base: DeskItem = { ...item, key: crypto.randomUUID(), slot, included: Boolean(item.card), picked: null, view: typedView(item.grading) };
        const line = shared?.lines[slot];
        if (!line) return base;
        const restored = withSharedCard(base, line.card);
        if (line.printing) waiting.set(slot, line.printing);
        return { ...restored, view: viewFromShare(line) ?? typedView(item.grading), included: restored.card ? !line.off : restored.included };
      });
      const removed = new Set((shared?.lines ?? []).flatMap((line, slot) => (line.removed ? [slot] : [])));
      restoring.current = waiting.size ? waiting : null;
      setItems(next.filter((item) => !removed.has(item.slot)));
      setPulled({ q: list.trim(), slots: payload.items.length });
      const ids = [...new Set(next.filter((item) => !removed.has(item.slot)).flatMap((item) => (item.card ? printingFamily(item.card, item.alternatives).map((card) => card.id) : [])))];
      void loadPrices(ids);
      void loadMarket(ids);
    } catch {
      setError("The catalog didn’t answer.");
    } finally {
      setPulling(false);
    }
  }

  function changeFilters(next: Filters) {
    // The top bar no longer offers a source picker, so nothing here
    // may move the Desk off all sources — belt and braces next to
    // validFilters, which normalizes restores and shared links.
    setFilters({ ...next, source: "all" });
    setItems((current) => current.map((item) => (item.view ? { ...item, view: null } : item)));
  }

  function choose(key: string, card: PublicCard) {
    setItems((current) =>
      current.map((item) =>
        item.key === key
          ? { ...item, card, status: "matched", confidence: 1, included: true, picked: null, alternatives: keptAfterChoice(item.card, item.alternatives, card) }
          : item,
      ),
    );
    void loadPrices([card.id]);
    void loadMarket([card.id]);
  }

  async function copyCard(card: PublicCard) {
    try {
      const blob = await firstCardBlob([card.large, card.small]);
      await copyBlob(blob);
      toast.success("Picture copied");
    } catch {
      try {
        const blob = await firstCardBlob([card.large, card.small]);
        downloadBlob(blob, fileSlug(card.name, card.setCode, card.number));
        toast("Couldn’t copy, so it downloaded instead");
      } catch {
        toast.error("The picture didn’t come through");
      }
    }
  }

  async function saveCard(card: PublicCard) {
    try {
      const blob = await firstCardBlob([card.large, card.small]);
      downloadBlob(blob, fileSlug(card.name, card.setCode, card.number));
    } catch {
      toast.error("The picture didn’t come through");
    }
  }

  async function makeSheet(copy: boolean) {
    const cells = items
      .filter((item) => item.included && item.card)
      .flatMap((item) => {
        const card = item.card as PublicCard;
        const quote = quotes[card.id];
        const family = printingFamily(card, item.alternatives);
        const variants = mergePrintings(family.map((member) => ({ cardId: member.id, variants: (member.id === card.id ? quote : quotes[member.id])?.variants ?? [] })));
        const active = resolveActive({ finish: item.finish, modifiers: item.modifiers, variants, pickedKey: item.picked, pickedCardId: card.id, loaded: family.every((member) => quotes[member.id] !== undefined) });
        const finish = finishOf(active.key);
        // The sheet's number line belongs to the selected printing's
        // owner — a Holo Umbreon prints H30/144, never 32/144.
        const owner = printingOwner(card, family, finish);
        const printing = variantFor(variants, active.key, active.cardId) ?? null;
        const copies = Math.min(item.quantity, 8);
        const grade = item.grading ? `${item.grading.company}${item.grading.grade ? ` ${item.grading.grade}` : ""}` : "";
        return Array.from({ length: copies }, () => ({
          srcs: [shownPicture(variants, active.key, finish, owner.small, owner.large, active.cardId), owner.large, owner.small],
          name: owner.name,
          line: [`${owner.setCode || owner.setName} · ${owner.printedTotal ? `${owner.number}/${owner.printedTotal}` : owner.number}`, variants.length > 1 && printing ? variantLabel(printing.key) : "", grade].filter(Boolean).join(" · "),
          finish,
          stamp: finish === "reverse" ? reverseStamp(owner.setId) : "",
          badge: variants.length > 1,
        }));
      })
      .slice(0, 36);
    if (cells.length === 0) {
      toast("Nothing is on the sheet yet");
      return;
    }
    setSheeting(true);
    try {
      const blob = await renderSheet(cells, title);
      if (copy) {
        try {
          await copyBlob(blob);
          toast.success("Sheet copied");
        } catch {
          downloadBlob(blob, "charsi-sheet.png");
          toast("Couldn’t copy the sheet, so it downloaded");
        }
      } else {
        downloadBlob(blob, "charsi-sheet.png");
      }
    } catch {
      toast.error("The sheet didn’t render");
    } finally {
      setSheeting(false);
    }
  }

  const matched = items.filter((item) => item.card).length;
  const picks = items.filter((item) => item.status === "ambiguous").length;
  const onSheet = items.filter((item) => item.included && item.card).length;
  const worth = items.reduce((sum, item) => {
    if (!item.card) return sum;
    const condition = item.view?.condition ?? filters.condition;
    const wear = item.view?.wear ?? filters.wear;
    if (condition === "raw" && wear !== "NM" && wear !== "any") return sum;
    const amount = marketAmount(item.modifiers, quotes[item.card.id], item.finish, item.picked);
    return amount == null ? sum : sum + amount * item.quantity;
  }, 0);
  const priced = items.filter((item) => {
    if (!item.card) return false;
    const condition = item.view?.condition ?? filters.condition;
    const wear = item.view?.wear ?? filters.wear;
    if (condition === "raw" && wear !== "NM" && wear !== "any") return false;
    return marketAmount(item.modifiers, quotes[item.card.id], item.finish, item.picked) != null;
  }).length;
  const listWorth = priced > 0 ? format(worth, "USD") : "";
  const skeletons = Math.min(8, Math.max(3, text.split(/\n|,/).filter((line) => line.trim()).length));
  // The match gutter's per-line states, from dropdown picks (pre-pull)
  // and pulled items (post-pull) — see desk-line-gutter.
  const deskLines = text.split("\n");
  const deskMatches = lineMatchStates(deskLines, linePicks, items, quotes);

  return (
    <div
      className="desk-enter min-h-full bg-[#14110e] text-[#f3ecdf]"
      onDragEnter={(event) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        dragDepth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if ([...event.dataTransfer.types].includes("Files")) event.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setOver(false);
      }}
      onDrop={(event) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        dragDepth.current = 0;
        setOver(false);
        void addPhotos([...event.dataTransfer.files]);
      }}
    >
      {over ? (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-[#14110e]/80">
          <p className="rounded-full bg-[#efe6d4] px-6 py-3 font-serif text-3xl text-[#241c14] italic">Drop the cards</p>
        </div>
      ) : null}
      <SiteHeader />

      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-8 px-4 py-6">
        <section className="rounded-[28px] bg-[#efe6d4] p-5 text-[#241c14] shadow-[0_24px_60px_rgba(0,0,0,0.35)] sm:p-7">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="font-serif text-3xl italic">The list</h2>
              <p className="mt-1 text-sm text-[#241c14]/70">Lay a list down. Every card on it keeps its own numbers.</p>
            </div>
            <button
              type="button"
              className="text-sm underline decoration-[#241c14]/30 underline-offset-4"
              onClick={() => {
                setText(SAMPLE_LIST);
                void pull(SAMPLE_LIST);
              }}
            >
              Use a messy sample
            </button>
          </div>
          <div className="mt-4 flex gap-2">
            <DeskLineGutter lines={deskLines} matches={deskMatches} innerRef={gutterInnerRef} lineHeights={lineHeights} />
            <SearchSuggest
              className="min-w-0 flex-1"
              line={caretLine.line}
              disabled={listening}
              onSelect={replaceCurrentLine}
              anchorTopPx={(() => {
                // The drawer sits just below the caret line (Dec 25,
                // Dan on phone: it ended up far from the line after
                // lines were deleted). Recomputed on every render, so
                // typing, deleting, and pasting all re-anchor it; the
                // dropdown glides to the new top instead of jumping.
                const lineIndex = text.slice(0, caretLine.start).split("\n").length - 1;
                return dropdownAnchorTopPx({
                  lineTop: caretLineTopPx(lineHeights, lineIndex),
                  lineHeight: lineHeights[lineIndex] ?? GUTTER_LINE_HEIGHT_PX,
                  scrollTop: boxScrollTop,
                });
              })()}
              anchorAboveTopPx={(() => {
                // The flip target when there is no room below the
                // caret line (Dec 25, Dan on phone: iOS autofill bar
                // + keyboard): the dropdown's bottom edge sits just
                // above the caret line and it grows upward.
                const lineIndex = text.slice(0, caretLine.start).split("\n").length - 1;
                return dropdownAboveTopPx({
                  lineTop: caretLineTopPx(lineHeights, lineIndex),
                  scrollTop: boxScrollTop,
                });
              })()}
            >
              <Textarea
                ref={textRef}
                value={text}
                readOnly={listening}
                onChange={(event) => {
                  setText(event.target.value);
                  setCaret(event.target.selectionStart ?? 0);
                }}
                onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
                onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
                onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
                onPaste={(event) => {
                  // A pasted list comes in one card per line (Dec 25:
                  // a comma-separated paste ran together on one line).
                  // The paste is inserted at the caret, normalized, and
                  // the caret lands after it — the drawer then opens
                  // for the line under the caret, as after typing.
                  const pasted = event.clipboardData.getData("text");
                  if (!pasted.includes(",") && !pasted.includes(";")) return;
                  event.preventDefault();
                  const normalized = oneCardPerLine(pasted);
                  const el = event.currentTarget;
                  const start = el.selectionStart ?? 0;
                  const end = el.selectionEnd ?? 0;
                  const joined = `${text.slice(0, start)}${normalized}${text.slice(end)}`;
                  setText(joined);
                  const at = start + normalized.length;
                  setCaret(at);
                  requestAnimationFrame(() => {
                    const target = textRef.current;
                    if (!target) return;
                    target.focus();
                    target.setSelectionRange(at, at);
                  });
                }}
                onScroll={(event) => {
                  // Keep the gutter's thumbnails on their lines: the
                  // gutter column translates by the textarea's scroll.
                  // The scroll position also re-anchors the drawer,
                  // which sits just below the caret line.
                  const gutter = gutterInnerRef.current;
                  if (gutter) gutter.style.transform = `translateY(${-event.currentTarget.scrollTop}px)`;
                  const overlay = overlayInnerRef.current;
                  if (overlay) overlay.style.transform = `translateY(${-event.currentTarget.scrollTop}px)`;
                  const next = event.currentTarget.scrollTop;
                  setBoxScrollTop((current) => (current === next ? current : next));
                }}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    void pull();
                  }
                }}
                aria-label="Card list"
                placeholder="Dragonite TRR stamp, Rayquaza ex 039, charzard base set 4"
                className="min-h-52 resize-y border-0 bg-transparent py-0 pl-6 pr-0 text-base leading-relaxed whitespace-pre-wrap break-words text-transparent caret-[#241c14] shadow-none placeholder:text-[#241c14]/35 focus-visible:ring-0 md:text-base"
              />
              {/* Hidden mirror of the textarea: same width, same text
                  classes, one div per logical line — measured so the
                  gutter slots and the drawer anchor sit on the lines
                  as they actually render (a long line wraps now).
                  aria-hidden, invisible, never focusable; it only
                  ever measures. The SearchSuggest wrapper is relative
                  and the textarea has no padding or border, so the
                  mirror's top is the textarea's top. */}
              <div ref={mirrorRef} aria-hidden="true" className="pointer-events-none invisible absolute inset-x-0 top-0">
                {text.split("\n").map((line, index) => (
                  <div key={index} className="min-h-[26px] pl-6 text-base leading-relaxed whitespace-pre-wrap break-words">
                    {line || "\u00a0"}
                  </div>
                ))}
              </div>
              {/* The line text itself, overlaid on the textarea (Dec 25,
                  Dan on his phone: a matched line has to LOOK resolved
                  at a glance). The textarea's own text is transparent —
                  the caret and selection still show through — and this
                  layer renders each line in its match treatment (checkmark
                  + deep green + row wash when matched, faded while
                  unmatched), so at a glance it is obvious what got
                  matched and what didn't. Same text classes and
                  widths as the textarea and the mirror, one div per
                  logical line, so the text wraps on exactly the same
                  translates with the textarea's scroll, like the
                  gutter. aria-hidden, pointer-events-none, never
                  focusable — the textarea stays the real control. */}
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                <div ref={overlayInnerRef} className="will-change-transform">
                  {deskLines.map((line, index) => {
                    // Matched reads as resolved three ways at once:
                    // a checkmark at the line start, a much deeper
                    // green, and a light wash across the row (the
                    // row class). The 24px left column is reserved
                    // on the textarea, the mirror, and here alike,
                    // so text wraps on exactly the same rows in all
                    // three layers; the check sits on the line's
                    // first visual row. Unmatched lines leave the
                    // slot empty and stay faded, so the two states
                    // are a real contrast, not a shade difference.
                    const state = deskMatches[index]?.state ?? "unmatched";
                    return (
                      <div
                        key={index}
                        className={`relative min-h-[26px] pl-6 text-base leading-relaxed whitespace-pre-wrap break-words ${lineRowClass(state)}`}
                      >
                        {lineShowsMatchMark(state) ? (
                          <Check aria-hidden className="absolute top-[5px] left-1 size-4 text-[#14532d]" strokeWidth={3} />
                        ) : null}
                        <span className={lineTextClass(state)}>{line || "\u00a0"}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </SearchSuggest>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={pulling || !text.trim()}
              onClick={() => void pull()}
              className="h-10 rounded-full bg-[#241c14] px-5 text-[#efe6d4] hover:bg-[#241c14]/90"
            >
              <Download className="size-4 shrink-0" aria-hidden />
              {pulling ? "Pulling…" : "Pull the cards"}
            </Button>
            <Button type="button" variant="outline" disabled={reading > 0} onClick={() => photosRef.current?.click()}>
              <ImagePlus className="size-4 shrink-0" aria-hidden />
              {reading > 0 ? `Reading ${reading}…` : "Add photos"}
            </Button>
            <VoiceButton
              filled={Boolean(text.trim())}
              busy={pulling}
              onListening={setListening}
              onText={(said) => {
                setText(said);
                void pull(said);
              }}
            />
            <input
              ref={photosRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              className="sr-only"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                if (files.length > 0) void addPhotos(files);
              }}
            />
            <p className="max-w-xl text-sm text-[#241c14]/70">
              Commas, new lines, or photos of one card front. You can also ask for a whole group, such as “include all the holo cards from Team Rocket Returns”. Speak a list only while the box is empty.
            </p>
          </div>
        </section>

        {error ? <p className="rounded-2xl border border-[#d4654f]/40 bg-[#d4654f]/10 px-4 py-3 text-sm">{error}</p> : null}

        {pulling && items.length === 0 ? (
          <ul className="flex flex-col gap-3" aria-busy="true" aria-label="Reading your list">
            {Array.from({ length: skeletons }, (_, index) => (
              <DeskRowSkeleton key={index} />
            ))}
          </ul>
        ) : null}

        {items.length > 0 ? (
          <section className="block space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="font-serif text-2xl italic">
                  {matched} on the desk{picks ? ` · ${picks} ${picks === 1 ? "needs" : "need"} a pick` : ""}
                  {listWorth ? ` · about ${listWorth} Near Mint on TCGplayer` : ""}
                </p>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#b3a694]">
                  {quoteSource || "Pictures are ready. Quotes follow."}
                  {ebayOn === false ? " eBay auctions and Buy It Now open as live searches until a key is connected." : ""}
                  {ebayOn === true && ebaySandbox ? " eBay sandbox key is connected. That test site has no live Pokémon auctions." : ""}
                  {ebayOn === true && !ebaySandbox && ebayLive === true ? " eBay auctions and Buy It Now are live." : ""}
                  {ebayOn === true && !ebaySandbox && ebayLive === false ? " No live eBay listings came back for these cards." : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={title}
                  onChange={(event) => setTitle(event.target.value.slice(0, 60))}
                  placeholder="Sheet title"
                  aria-label="Sheet title"
                  className="h-8 w-40"
                />
                <Button type="button" size="sm" variant="secondary" className="gap-1.5" disabled={sheeting || onSheet === 0} onClick={() => void makeSheet(false)}>
                  <Download className="size-4 shrink-0" aria-hidden />
                  {sheeting ? "Drawing…" : `Download sheet (${onSheet})`}
                </Button>
                <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={sheeting || onSheet === 0} onClick={() => void makeSheet(true)}>
                  <Copy className="size-4 shrink-0" aria-hidden />
                  Copy sheet
                </Button>
              </div>
            </div>
            <DeskNav items={items} activeKey={activeNavKey} />
            <div className="flex flex-wrap items-end justify-between gap-3">
              <MarketFilters filters={filters} onChange={changeFilters} />
              <div className="hidden items-center gap-1.5 lg:flex" role="group" aria-label="Cards per row">
                <span className="text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">Per row</span>
                <Button type="button" size="sm" variant={columns === 1 ? "default" : "outline"} aria-pressed={columns === 1} onClick={() => setColumns(1)}>
                  One
                </Button>
                <Button type="button" size="sm" variant={columns === 2 ? "default" : "outline"} aria-pressed={columns === 2} onClick={() => setColumns(2)}>
                  Two
                </Button>
              </div>
            </div>
            <HoldingsProvider>
            <Board
              items={items}
              quotes={quotes}
              loadingQuotes={loadingQuotes}
              lanes={lanes}
              pins={pins}
              filters={filters}
              onPin={(id, pin) => setPins((current) => ({ ...current, [id]: pin }))}
              onInclude={(key, included) => setItems((current) => current.map((item) => (item.key === key ? { ...item, included } : item)))}
              onRemove={(key) => setItems((current) => current.filter((item) => item.key !== key))}
              onChoose={choose}
              onView={(key, view) => setItems((current) => current.map((item) => (item.key === key ? { ...item, view } : item)))}
              onPick={(key, cardId, variantKey) => {
                setItems((current) =>
                  current.map((item) => {
                    if (item.key !== key || !item.card) return item;
                    const family = printingFamily(item.card, item.alternatives);
                    const next = family.find((card) => card.id === cardId) ?? item.card;
                    const outside = item.alternatives.filter((alt) => !family.some((member) => member.id === alt.id));
                    return {
                      ...item,
                      card: next,
                      alternatives: [...family.filter((member) => member.id !== next.id), ...outside],
                      picked: variantKey,
                      status: outside.length === 0 ? "matched" : item.status,
                      included: true,
                    };
                  }),
                );
              }}
              onCopy={(card) => void copyCard(card)}
              onSave={(card) => void saveCard(card)}
              onZoom={setZoom}
              columns={columns}
            />
            </HoldingsProvider>
          </section>
        ) : null}
      </main>

      <Dialog open={zoom != null} onOpenChange={(open) => !open && setZoom(null)}>
        <DialogContent className="bg-[#1c1814] sm:max-w-3xl">
          {zoom ? (
            <>
              <DialogHeader>
                <DialogTitle className="font-serif text-2xl italic">{zoom.card.name}</DialogTitle>
                <DialogDescription>
                  {zoom.card.setName} · {zoom.card.number}
                  {zoom.card.printedTotal ? `/${zoom.card.printedTotal}` : ""} · {zoom.card.rarity}
                </DialogDescription>
              </DialogHeader>
              <div className="mx-auto w-full max-w-[22rem]">
                <CardPicture src={zoom.src} backup={zoom.card.small} alt={zoom.card.name} finish={zoom.finish} stamp={zoom.stamp} badge={zoom.badge} width={480} height={670} priority />
              </div>
              <div className="flex gap-2">
                <Button type="button" onClick={() => void copyCard(zoom.card)}>Copy this picture</Button>
                <Button type="button" variant="secondary" onClick={() => void saveCard(zoom.card)}>Save this picture</Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function emptySubscribe() {
  return () => {};
}

function speechAvailable(): boolean {
  const host = window as unknown as { SpeechRecognition?: new () => Ear; webkitSpeechRecognition?: new () => Ear };
  return Boolean(host.SpeechRecognition || host.webkitSpeechRecognition);
}

type Heard = { results: ArrayLike<{ 0?: { transcript?: string } }> };

type Ear = {
  lang: string;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: Heard) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

function VoiceButton({
  filled,
  busy,
  onListening,
  onText,
}: {
  filled: boolean;
  busy: boolean;
  onListening: (listening: boolean) => void;
  onText: (text: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const supported = useSyncExternalStore(emptySubscribe, speechAvailable, () => false);
  const ear = useRef<Ear | null>(null);

  function toggle() {
    if (listening) {
      ear.current?.stop();
      return;
    }
    const host = window as unknown as { SpeechRecognition?: new () => Ear; webkitSpeechRecognition?: new () => Ear };
    const Ctor = host.SpeechRecognition || host.webkitSpeechRecognition;
    if (!Ctor || filled) return;
    const recognition = new Ctor();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const said = event.results[0]?.[0]?.transcript?.trim() ?? "";
      if (said) onText(said);
    };
    recognition.onend = () => {
      setListening(false);
      onListening(false);
    };
    recognition.onerror = () => {
      setListening(false);
      onListening(false);
    };
    ear.current = recognition;
    setListening(true);
    onListening(true);
    recognition.start();
  }

  return (
    <Button
      type="button"
      variant="outline"
      disabled={!supported || filled || busy}
      onClick={toggle}
      title={supported ? (filled ? "Clear the list to speak" : "Speak a list") : "Voice input needs Chrome"}
    >
      {listening ? "Listening…" : "Speak a list"}
    </Button>
  );
}
