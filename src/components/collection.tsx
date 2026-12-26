"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { CardPicture } from "@/components/card-picture";
import { PokeballIcon, SwordIcon } from "@/components/charsi-icons";
import { Slab } from "@/components/slab";
import { Button } from "@/components/ui/button";
import { Trash2 } from "lucide-react";
import { Pressable } from "@/components/ui/ripple";
import { CollectionGridSkeleton } from "@/components/skeletons";
import { findPrinting, cardHref, printingName } from "@/lib/printing";
import { pickVariant, shownPicture } from "@/lib/facts";
import { money } from "@/lib/format";
import { gradeScope } from "@/lib/grade-scope";
import { printKey } from "@/lib/prints";
import { NO_RECORDED_SALES_BODY, NO_RECORDED_SALES_HEADING } from "./listing-sales-view";
import { ListingFavoritesSection } from "./listing-favorites-section";
import { Tooltip } from "./tooltip";
import { useCurrency } from "@/components/currency";
import { certLookupUrl } from "@/lib/cert";
import { preparePhotoFile } from "@/lib/photo-compress";
import { LISTING_PHOTO_INPUT_ACCEPT } from "@/lib/listing-photos";
import { finishOf, releaseYear, reverseStamp } from "@/lib/format";
import { WEAR_LABEL, isWear } from "@/lib/wear";
import type { PriceQuote, PublicCard } from "@/lib/types";

export type Entry = {
  id: string;
  cardId: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  printing: string | null;
  wear?: string | null;
  quantity: number;
  addedAt: number;
  certNumber?: string | null;
  slabPhotos?: string[];
  maxPriceCents?: number | null;
  /** Per-copy alert toggles (Dec 25, ~02:46am) — absent means ON. */
  notifyNew?: boolean;
  notifySold?: boolean;
  card: PublicCard;
};

type Tab = "all" | "raw" | "graded";

/** One comp answer from POST /api/market-value for a graded entry. */
export type GradedComp = {
  medianCents: number | null;
  estimateHidden: boolean;
  thinMarket: boolean;
  saleCount: number;
  lowCents: number | null;
  highCents: number | null;
};

/**
 * The deduped (printKey, scope) pairs a collection needs comps for —
 * graded entries with a company + grade. A graded entry missing
 * either is skipped: its query carries no grade terms, so it must
 * not claim a grade.
 */
export function gradedCompKeys(entries: Entry[]): { printKey: string; scope: string }[] {
  const seen = new Map<string, { printKey: string; scope: string }>();
  for (const entry of entries) {
    if (entry.kind !== "graded" || !entry.company || !entry.grade) continue;
    const key = printKey(entry.cardId, entry.printing ?? "normal");
    const scope = gradeScope({ company: entry.company, grade: entry.grade });
    seen.set(`${key}::${scope}`, { printKey: key, scope });
  }
  return [...seen.values()];
}

/** The comp key for one graded entry, or null when it has no company/grade. */
export function gradedCompKey(entry: Entry): string | null {
  if (entry.kind !== "graded" || !entry.company || !entry.grade) return null;
  return `${printKey(entry.cardId, entry.printing ?? "normal")}::${gradeScope({ company: entry.company, grade: entry.grade })}`;
}

/**
 * The value line for a graded tile, from Charsi's own recorded sales
 * (Dan Dec 25 ~04:46am — no "no free feed" dead end). Null while the
 * comp fetch hasn't settled, so the no-data state never flashes
 * before the fetch lands, and for entries with no company/grade.
 *
 * The visible text is compact — a number first. When the number alone
 * isn't the whole story, `tooltip` carries the confidence explanation
 * one tap/hover away (Dan Dec 25 ~8:54pm): when recorded sales
 * disagree too much for a comp estimate, the line shows just the range
 * and the reason lives in the tooltip. The "No sales recorded yet."
 * line is untouched by that change — it stays short inline text.
 */
export type GradedValueLine = {
  /** The compact visible text — a number first. */
  text: string;
  /** Confidence explanation for the tooltip, when the number alone isn't the whole story. */
  tooltip?: string;
  /** Accessible label for the tooltip trigger. */
  tooltipLabel?: string;
};

export function gradedValueLine(entry: Entry, comp: GradedComp | undefined, loaded: boolean): GradedValueLine | null {
  if (entry.kind !== "graded" || !entry.company || !entry.grade || !loaded) return null;
  if (comp && comp.medianCents != null) {
    return { text: `${entry.company} ${entry.grade} comp ${money(comp.medianCents / 100, "USD")} each · ${comp.saleCount} sale${comp.saleCount === 1 ? "" : "s"}${comp.thinMarket ? " · Thin market — few recent sales" : ""}` };
  }
  if (comp?.estimateHidden) {
    const range =
      comp.lowCents != null && comp.highCents != null
        ? `${money(comp.lowCents / 100, "USD")}–${money(comp.highCents / 100, "USD")}`
        : null;
    return {
      text: range ?? "No comp estimate",
      tooltip: `Recorded sales disagree too much for a comp estimate — ${comp.saleCount} sale${comp.saleCount === 1 ? "" : "s"}.`,
      tooltipLabel: "Why no comp estimate?",
    };
  }
  if (comp && comp.saleCount === 0) return { text: NO_RECORDED_SALES_HEADING };
  return null;
}

/** Add or change the cert on a graded entry saved earlier. Resolving the slab photo happens server-side; a failed lookup keeps the cert. */
function CertEditor({ entry, endpoint, onSaved }: { entry: Entry; endpoint: "/api/collection" | "/api/wishlist"; onSaved: (entries: Entry[]) => void }) {
  const [open, setOpen] = useState(false);
  const [cert, setCert] = useState(entry.certNumber ?? "");
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function readFromPhoto(file: File) {
    if (!entry.company) return;
    // A phone photo is usually over the OCR route's 700 KB cap — shrink
    // it on-device first so the cert read works instead of erroring.
    const prepared = await preparePhotoFile(file);
    if (prepared.size === 0 || prepared.size > 700_000 || !["image/jpeg", "image/png", "image/webp"].includes(prepared.type)) {
      setError("That photo must be a JPEG, PNG, or WebP under 700 KB.");
      return;
    }
    setReading(true);
    setError(null);
    const form = new FormData();
    form.append("image", prepared);
    form.append("company", entry.company);
    try {
      const response = await fetch("/api/ocr", { method: "POST", body: form });
      const payload = (await response.json()) as { certNumber?: string | null; error?: string };
      if (response.ok && payload.certNumber) setCert(payload.certNumber);
      else setError(payload.error ?? "Couldn’t read a cert off that photo.");
    } catch {
      setError("That photo didn’t read.");
    } finally {
      setReading(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    const response = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: entry.id, certNumber: cert }) });
    const payload = (await response.json().catch(() => ({}))) as { entries?: Entry[]; error?: string };
    setSaving(false);
    if (!response.ok || !payload.entries) {
      setError(payload.error ?? "That didn’t save.");
      return;
    }
    onSaved(payload.entries);
    setOpen(false);
    toast.success("Cert saved.");
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-[#ecd0ab] hover:underline">
        {entry.certNumber ? "Change cert" : "Add cert"}
      </button>
    );
  }
  return (
    <span className="mt-1.5 flex flex-wrap items-center gap-2">
      <input
        value={cert}
        onChange={(event) => setCert(event.target.value)}
        inputMode="text"
        autoCapitalize="characters"
        placeholder={entry.company === "TAG" ? "P1234567" : "12345678"}
        aria-label="Cert number"
        className="h-8 w-36 rounded-lg border border-white/15 bg-[#14110e] px-2.5 text-xs text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
      />
      <label className="cursor-pointer rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#f3ecdf] hover:border-white/30">
        {reading ? "Reading…" : "Read from photo"}
        <input
          type="file"
          accept={LISTING_PHOTO_INPUT_ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void readFromPhoto(file);
            event.target.value = "";
          }}
        />
      </label>
      <button type="button" disabled={saving} onClick={() => void save()} className="rounded-full bg-[#d4a574] px-2.5 py-1 text-xs font-medium text-[#1c1814] disabled:opacity-50">
        {saving ? "Saving…" : "Save"}
      </button>
      <button type="button" onClick={() => setOpen(false)} className="text-xs text-[#b3a694] hover:underline">
        Cancel
      </button>
      {error ? <span className="w-full text-xs text-[#e8a0a0]">{error}</span> : null}
    </span>
  );
}

/**
 * Per-copy alert toggles (Dec 25, ~02:46am — the wishlist is the only
 * watch now that saved searches are gone). Wishlist tiles only: flip
 * "notify me on new listings" / "notify me when one sells" for this
 * copy and it sticks via PATCH. Both on by default; turning one off
 * keeps the copy on the wishlist, it just stays quiet.
 */
export function AlertToggles({ entry, endpoint, onSaved }: { entry: Entry; endpoint: "/api/wishlist"; onSaved: (entries: Entry[]) => void }) {
  const [saving, setSaving] = useState(false);
  async function flip(key: "notifyNew" | "notifySold", next: boolean) {
    setSaving(true);
    try {
      const response = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: entry.id, [key]: next }) });
      const payload = (await response.json().catch(() => ({}))) as { entries?: Entry[]; error?: string };
      if (!response.ok || !payload.entries) {
        toast.error(payload.error ?? "That didn’t save.");
        return;
      }
      onSaved(payload.entries);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="mt-3 flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-2">
      <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-[#f3ecdf]">
        <input type="checkbox" checked={entry.notifyNew !== false} disabled={saving} onChange={(event) => void flip("notifyNew", event.target.checked)} className="h-5 w-5 shrink-0 accent-[#d4a574]" />
        Notify me on new listings
      </label>
      <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-[#f3ecdf]">
        <input type="checkbox" checked={entry.notifySold !== false} disabled={saving} onChange={(event) => void flip("notifySold", event.target.checked)} className="h-5 w-5 shrink-0 accent-[#d4a574]" />
        Notify me when one sells
      </label>
    </div>
  );
}

function Tile({ entry, value, comp, compsLoaded, onQuantity, onRemove, onSaved, endpoint, listable, newCount }: { entry: Entry; value: number | null; comp?: GradedComp; compsLoaded?: boolean; onQuantity: (entry: Entry, quantity: number) => void; onRemove: (entry: Entry) => void; onSaved: (entries: Entry[]) => void; endpoint: "/api/collection" | "/api/wishlist"; listable: boolean; newCount?: number }) {
  const { format } = useCurrency();
  const finish = finishOf(entry.printing);
  const gradedLine = entry.kind === "graded" ? gradedValueLine(entry, comp, compsLoaded ?? false) : null;
  const [slabFailed, setSlabFailed] = useState(false);
  const slabPhoto = entry.kind === "graded" && !slabFailed ? entry.slabPhotos?.[0] : undefined;
  const lookup = entry.kind === "graded" && entry.company && entry.certNumber ? certLookupUrl(entry.company, entry.certNumber) : null;
  const picture = (
    <CardPicture
      src={shownPicture([], entry.printing, finish, entry.card.small, entry.card.large)}
      alt={entry.card.name}
      finish={finish}
      stamp={finish === "reverse" ? reverseStamp(entry.card.setId) : ""}
      width={245}
      height={342}
    />
  );
  return (
    <li className="flex gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-3">
      <Pressable sameTab href={cardHref(entry.cardId, entry.printing)} className={`block shrink-0 self-start rounded-md ${entry.kind === "graded" ? "w-28 sm:w-32" : "w-20 sm:w-24"}`}>
        {slabPhoto ? (
          <img src={slabPhoto} alt={`${entry.card.name} slab`} className="aspect-[245/342] w-full rounded-md bg-[#2a241e] object-contain" onError={() => setSlabFailed(true)} />
        ) : entry.kind === "graded" && entry.company && entry.grade ? (
          <Slab company={entry.company} grade={entry.grade}>
            {picture}
          </Slab>
        ) : (
          picture
        )}
      </Pressable>
      <div className="flex min-w-0 flex-1 flex-col">
        <a href={cardHref(entry.cardId, entry.printing)} className="truncate font-serif text-xl leading-tight hover:underline">
          {entry.card.name}
        </a>
        {newCount != null && newCount > 0 ? (
          <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#7db4ff]">
            <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-[#3b82f6]" />
            {newCount} new
          </p>
        ) : null}
        <p className="mt-0.5 text-xs text-[#b3a694]">
          {[entry.card.setName, releaseYear(entry.card.releaseDate), entry.card.printedTotal ? `${entry.card.number}/${entry.card.printedTotal}` : entry.card.number, entry.printing ? printingName(entry.printing) : ""].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${entry.kind === "graded" ? "bg-[#d4a574]/25 text-[#ecd0ab]" : "bg-white/10 text-[#f3ecdf]"}`}>
            {entry.kind === "graded" ? `${entry.company} ${entry.grade}` : isWear(entry.wear) ? WEAR_LABEL[entry.wear] : "Raw"}
          </span>
        </p>
        {entry.kind === "graded" ? (
          <p className="mt-1.5 text-xs text-[#b3a694]">
            {entry.certNumber ? (
              <>
                Cert #{entry.certNumber}
                {lookup ? (
                  <>
                    {" · "}
                    <a href={lookup} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                      Verify on {entry.company}
                    </a>
                  </>
                ) : null}
                {" · "}
              </>
            ) : null}
            <CertEditor entry={entry} endpoint={endpoint} onSaved={onSaved} />
          </p>
        ) : null}
        {entry.kind === "graded" ? (
          gradedLine ? (
            <p className="mt-2 text-sm leading-relaxed text-[#b3a694]">
              {gradedLine.text}
              {gradedLine.tooltip ? (
                <>
                  {" "}
                  <Tooltip label={gradedLine.tooltipLabel ?? "About this value"}>{gradedLine.tooltip}</Tooltip>
                </>
              ) : null}
              {gradedLine.text === NO_RECORDED_SALES_HEADING ? (
                <>
                  {" "}
                  <Tooltip label="Why no sales yet?">{NO_RECORDED_SALES_BODY}</Tooltip>
                </>
              ) : null}
            </p>
          ) : null
        ) : value != null ? (
          <p className="mt-2 text-sm text-[#b3a694]">Near Mint market {format(value, "USD")} each</p>
        ) : null}
        {endpoint === "/api/wishlist" ? <AlertToggles entry={entry} endpoint={endpoint} onSaved={onSaved} /> : null}
        {/*
          Actions flow right after the tile content, never bottom-pinned:
          a tall slab image sets the tile height, and mt-auto here used to
          strand the stepper at the bottom of graded tiles. The row wraps
          so "List this copy" never crushes on narrow tiles.
        */}
        <div className="flex flex-wrap items-center gap-2 pt-3">
          <span className="flex shrink-0 items-center gap-2">
            <Button type="button" size="sm" variant="outline" aria-label="One fewer" disabled={entry.quantity <= 1} onClick={() => onQuantity(entry, entry.quantity - 1)}>
              −
            </Button>
            <span className="w-6 text-center tabular-nums">{entry.quantity}</span>
            <Button type="button" size="sm" variant="outline" aria-label="One more" onClick={() => onQuantity(entry, entry.quantity + 1)}>
              +
            </Button>
          </span>
          {listable ? (
            <Pressable sameTab href={`/listings/new?entry=${encodeURIComponent(entry.id)}`} className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm text-[#ecd0ab] hover:underline">
              <SwordIcon className="size-4 shrink-0" /> List this copy
            </Pressable>
          ) : null}
          <Button type="button" size="sm" variant="destructive" className="gap-1.5 shrink-0" onClick={() => onRemove(entry)}>
            <Trash2 className="size-4 shrink-0" aria-hidden />
            Remove
          </Button>
        </div>
      </div>
    </li>
  );
}

function choices(entries: Entry[], pick: (entry: Entry) => string): string[] {
  return [...new Set(entries.map(pick).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function Holdings({
  title,
  blurb,
  endpoint,
  empty,
  signin,
  above,
}: {
  title: string;
  blurb: string;
  endpoint: "/api/collection" | "/api/wishlist";
  empty: string;
  signin: string;
  /** Extra section above the tiles — the favorited Charsi listings on the wishlist (the Watching home). */
  above?: ReactNode;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [setName, setSetName] = useState("");
  const [year, setYear] = useState("");
  const [artist, setArtist] = useState("");
  const [quotes, setQuotes] = useState<Record<string, PriceQuote | null>>({});
  const [newCounts, setNewCounts] = useState<Record<string, number> | null>(null);
  const [comps, setComps] = useState<Record<string, GradedComp>>({});
  const [compsFetched, setCompsFetched] = useState(false);
  const seenMarked = useRef(false);
  const isWishlist = endpoint === "/api/wishlist";

  useEffect(() => {
    let live = true;
    fetch(endpoint)
      .then(async (response) => {
        if (!live) return;
        if (response.status === 401) {
          setError("signin");
          setEntries([]);
          return;
        }
        const payload = (await response.json()) as { entries?: Entry[] };
        if (!response.ok) throw new Error("load");
        setEntries(payload.entries ?? []);
      })
      .catch(() => {
        if (!live) return;
        setError("failed");
        setEntries([]);
      });
    return () => {
      live = false;
    };
  }, [endpoint]);

  const rawIds = useMemo(() => [...new Set((entries ?? []).filter((entry) => entry.kind === "raw").map((entry) => entry.cardId))].slice(0, 80), [entries]);

  // Wishlist only: show a blue dot with how many listings are new since
  // the last visit, then mark everything seen so the next visit starts
  // fresh. Runs once per page load; a failed counts fetch stays silent
  // (no badge) instead of breaking the wishlist.
  useEffect(() => {
    if (!isWishlist || entries === null || entries.length === 0 || seenMarked.current) return;
    seenMarked.current = true;
    let live = true;
    fetch("/api/favorites/new")
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { counts?: { cardId: string; printSlug: string; newCount: number }[] } | null) => {
        if (!live || !payload?.counts) return;
        const map: Record<string, number> = {};
        for (const count of payload.counts) map[`${count.cardId}::${count.printSlug}`] = count.newCount;
        setNewCounts(map);
        fetch("/api/favorites/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) }).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [isWishlist, entries]);
  const rawKey = rawIds.join(",");
  useEffect(() => {
    if (!rawKey) return;
    let live = true;
    fetch("/api/prices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: rawKey.split(",") }) })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { quotes?: Record<string, PriceQuote | null> } | null) => {
        if (live && payload?.quotes) setQuotes(payload.quotes);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [rawKey]);

  // Graded comps come from Charsi's own recorded sales (POST
  // /api/market-value, stored rows only) — the same endpoint the
  // listing rows use. Fails silent like the quotes fetch: no comp
  // line, never an error banner. Loaded is derived, never set
  // synchronously in the effect: with no graded entries there is
  // nothing to fetch, so the tiles are loaded from the start.
  const gradedKey = useMemo(() => gradedCompKeys(entries ?? []).map(({ printKey: key, scope }) => `${key}::${scope}`).join(","), [entries]);
  const compsLoaded = compsFetched || gradedKey === "";
  useEffect(() => {
    if (!gradedKey) return;
    let live = true;
    const items = gradedKey.split(",").map((key) => {
      const sep = key.lastIndexOf("::");
      return { printKey: key.slice(0, sep), scope: key.slice(sep + 2) };
    });
    fetch("/api/market-value", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { values?: (GradedComp & { printKey: string; scope: string })[] } | null) => {
        if (!live || !payload?.values) return;
        const map: Record<string, GradedComp> = {};
        for (const value of payload.values) map[`${value.printKey}::${value.scope}`] = value;
        setComps(map);
        setCompsFetched(true);
      })
      .catch(() => {
        if (live) setCompsFetched(true);
      });
    return () => {
      live = false;
    };
  }, [gradedKey]);

  function valueOf(entry: Entry): number | null {
    if (entry.kind === "graded") {
      const key = gradedCompKey(entry);
      const comp = key ? comps[key] : undefined;
      return comp?.medianCents != null ? comp.medianCents / 100 : null;
    }
    const variants = quotes[entry.cardId]?.variants ?? [];
    return (findPrinting(variants, entry.printing) ?? pickVariant([], variants))?.market ?? null;
  }

  async function change(entry: Entry, quantity: number) {
    const response = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: entry.id, quantity }) });
    if (response.ok) setEntries(((await response.json()) as { entries: Entry[] }).entries);
    else toast.error("That didn’t save.");
  }

  async function remove(entry: Entry) {
    const response = await fetch(`${endpoint}?id=${encodeURIComponent(entry.id)}`, { method: "DELETE" });
    if (response.ok) {
      setEntries(((await response.json()) as { entries: Entry[] }).entries);
      toast.success(`${entry.card.name} removed.`);
    } else toast.error("That didn’t remove.");
  }

  const listed = entries ?? [];
  const sets = choices(listed, (entry) => entry.card.setName);
  const years = choices(listed, (entry) => entry.card.releaseDate.slice(0, 4)).sort((a, b) => b.localeCompare(a));
  const artists = choices(listed, (entry) => entry.card.artist);
  const shown = listed.filter((entry) => {
    if (tab !== "all" && entry.kind !== tab) return false;
    if (setName && entry.card.setName !== setName) return false;
    if (year && !entry.card.releaseDate.startsWith(year)) return false;
    if (artist && entry.card.artist !== artist) return false;
    return true;
  });
  const count = (kind: Tab) => (entries ?? []).filter((entry) => kind === "all" || entry.kind === kind).reduce((sum, entry) => sum + entry.quantity, 0);
  // The worth total is raw market + graded comps: a total that silently
  // excluded graded copies while claiming to be the collection's market
  // value was the old bug — graded lines had no value at all.
  const rawWorth = (entries ?? []).filter((entry) => entry.kind === "raw").reduce((sum, entry) => sum + (valueOf(entry) ?? 0) * entry.quantity, 0);
  const gradedWorth = (entries ?? []).filter((entry) => entry.kind === "graded").reduce((sum, entry) => sum + (valueOf(entry) ?? 0) * entry.quantity, 0);
  const totalWorth = rawWorth + gradedWorth;
  const { format } = useCurrency();

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">{title}</h1>
          <p className="mt-2 text-sm text-[#b3a694]">{blurb}</p>
        </div>

        {above}

        {error === "signin" ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">{signin}</p>
            <SignInButton />
          </div>
        ) : error === "failed" ? (
          <p className="rounded-2xl border border-dashed border-white/15 p-6 text-sm text-[#b3a694]">{title} didn’t load. Reload to try again.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {(["all", "raw", "graded"] as const).map((key) => (
                <Button key={key} type="button" size="sm" variant={tab === key ? "default" : "outline"} aria-pressed={tab === key} className="rounded-full" onClick={() => setTab(key)}>
                  {key === "all" ? "All" : key === "raw" ? "Raw" : "Graded"} · {count(key)}
                </Button>
              ))}
              {totalWorth > 0 ? (
                <span className="ml-auto text-sm text-[#b3a694]">
                  Copies at market: <span className="font-serif text-xl text-[#f3ecdf]">{format(totalWorth, "USD")}</span>
                  {rawWorth > 0 && gradedWorth > 0 ? (
                    <span className="ml-2 text-xs">
                      raw {format(rawWorth, "USD")} · graded {format(gradedWorth, "USD")}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Filter label="Set" value={setName} options={sets} onChange={setSetName} />
              <Filter label="Year" value={year} options={years} onChange={setYear} />
              <Filter label="Artist" value={artist} options={artists} onChange={setArtist} />
            </div>
            {entries === null ? (
              <CollectionGridSkeleton />
            ) : shown.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
                {entries.length === 0 ? <PokeballIcon className="size-10 shrink-0 text-[#d4a574]" label="Nothing here yet" /> : null}
                <p>{entries.length === 0 ? empty : "Nothing matches these filters."}</p>
              </div>
            ) : (
              <ul className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
                {/*
                  Tiles hug their own height: a graded slab is much taller
                  than a raw picture, and stretching short tiles to the row
                  height strands the raw price above a void. Tile actions
                  flow right after the content instead of pinning to the
                  bottom (see Tile).
                */}
                {shown.map((entry) => (
                  <Tile
                    key={entry.id}
                    entry={entry}
                    value={valueOf(entry)}
                    comp={entry.kind === "graded" ? comps[gradedCompKey(entry) ?? ""] : undefined}
                    compsLoaded={compsLoaded}
                    onQuantity={change}
                    onRemove={remove}
                    onSaved={setEntries}
                    endpoint={endpoint}
                    listable={endpoint === "/api/collection"}
                    newCount={isWishlist ? newCounts?.[`${entry.cardId}::${entry.printing ?? ""}`] : undefined}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function Filter({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-[#b3a694]">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)} className="h-8 rounded-full border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]">
        <option value="">All</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CollectionView() {
  return (
    <Holdings
      title="My Collection"
      blurb="Raw and graded copies live side by side. A graded copy shows the company slab with the card inside it."
      endpoint="/api/collection"
      empty="Nothing here yet. Open a card and save a copy to My Collection."
      signin="Sign in with Discord to keep a collection."
    />
  );
}

export function WishlistView() {
  return (
    <Holdings
      title="My Wishlist"
      blurb="Wish for one exact copy: a printing, and a company and grade when you want a slab."
      endpoint="/api/wishlist"
      empty="Nothing here yet. Open a card and save a copy to My Wishlist."
      signin="Sign in with Discord to keep a wishlist."
      above={<ListingFavoritesSection />}
    />
  );
}
