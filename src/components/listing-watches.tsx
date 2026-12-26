"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Heart } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ListRow,
  ListRowAside,
  ListRowBody,
  ListRowMeta,
  ListRowMetaText,
  ListRowPrice,
  ListRows,
  ListRowTile,
  ListRowTitle,
  StatusPill,
} from "./list-row";
import { money } from "@/lib/format";
import type { ExtractedListing, ListingWatch } from "@/lib/ebay-listing-watch";

/**
 * The listing half of the Watching home (/wishlist): every eBay
 * auction the user is watching, as a full visual card — thumbnail
 * (by eBay URL, never stored), title, current bid, when it was
 * listed, when it ends (live countdown), the eBay link, and a heart
 * to stop watching. Card watches live below in the wishlist tiles;
 * listing watches end with the auction, card watches never do.
 *
 * The add-watch form follows the photo-upload feedback rule: while
 * the listing is being pulled the form says so ("Pulling the
 * listing from eBay…"), then it shows exactly what was extracted
 * (title, price, end time, matched card) for the user to confirm,
 * and a failure shows the SPECIFIC reason with a working retry —
 * never a bare spinner, never a silent failure.
 */

type Phase = "idle" | "pulling" | "preview" | "confirming" | "error";

function parseMaxInput(value: string): { cents: number | null; error: string | null } {
  const trimmed = value.trim().replace(/[$,\s]/g, "");
  if (trimmed === "") return { cents: null, error: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return { cents: null, error: "Max looks like $500." };
  return { cents: Math.round(parsed * 100), error: null };
}

function formatEndsIn(ms: number): string {
  if (ms <= 0) return "ended";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m left`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m left`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h left`;
}

/** Live countdown to the listing's end, ticking every 30 seconds. */
function TimeLeft({ endsAt }: { endsAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  if (!endsAt) return null;
  const endMs = Date.parse(endsAt);
  if (!Number.isFinite(endMs)) return null;
  return <ListRowMetaText>{formatEndsIn(endMs - now)}</ListRowMetaText>;
}

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function ListingWatchesSection() {
  const [watches, setWatches] = useState<ListingWatch[] | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [max, setMax] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [preview, setPreview] = useState<ExtractedListing | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [armingStop, setArmingStop] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const response = await fetch("/api/ebay-watches");
      if (response.status === 401) {
        // Signed out — the wishlist below shows the sign-in box;
        // this section stays out of the way entirely.
        setSignedOut(true);
        setWatches([]);
        return;
      }
      if (!response.ok) throw new Error("load");
      const payload = (await response.json()) as { watches?: ListingWatch[] };
      setWatches(payload.watches ?? []);
    } catch {
      setLoadError("Your watched listings didn't load.");
    }
  }, []);

  useEffect(() => {
    let live = true;
    fetch("/api/ebay-watches")
      .then(async (response) => {
        if (!live) return;
        if (response.status === 401) {
          // Signed out — the wishlist below shows the sign-in box;
          // this section stays out of the way entirely.
          setSignedOut(true);
          setWatches([]);
          return;
        }
        if (!response.ok) throw new Error("load");
        const payload = (await response.json()) as { watches?: ListingWatch[] };
        setWatches(payload.watches ?? []);
      })
      .catch(() => {
        if (!live) return;
        setLoadError("Your watched listings didn't load.");
      });
    return () => {
      live = false;
    };
  }, []);

  async function pull() {
    const maxParsed = parseMaxInput(max);
    if (maxParsed.error) {
      setFormError(maxParsed.error);
      setPhase("error");
      return;
    }
    if (!link.trim()) {
      setFormError("Paste the eBay listing link first.");
      setPhase("error");
      return;
    }
    setPhase("pulling");
    setFormError(null);
    setPreview(null);
    try {
      const response = await fetch("/api/ebay-watches/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ link: link.trim() }),
      });
      const payload = (await response.json().catch(() => null)) as { listing?: ExtractedListing; error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "eBay didn't answer.");
      setPreview(payload?.listing ?? null);
      setPhase("preview");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "eBay didn't answer.");
      setPhase("error");
    }
  }

  async function confirm() {
    if (!preview) return;
    const maxParsed = parseMaxInput(max);
    if (maxParsed.error) {
      setFormError(maxParsed.error);
      setPhase("error");
      return;
    }
    setPhase("confirming");
    try {
      const response = await fetch("/api/ebay-watches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ link: link.trim(), maxBidCents: maxParsed.cents }),
      });
      const payload = (await response.json().catch(() => null)) as { watch?: ListingWatch; error?: string; notAuction?: boolean } | null;
      if (!response.ok) throw new Error(payload?.error ?? "That didn't save.");
      if (payload?.watch) setWatches((current) => [payload.watch!, ...(current ?? []).filter((watch) => watch.id !== payload.watch!.id)]);
      setLink("");
      setMax("");
      setPreview(null);
      setPhase("idle");
      toast.success(payload?.notAuction ? "Card added to your wishlist — that's a Buy It Now, so there's no auction to watch." : "Watching this listing.");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "That didn't save.");
      setPhase("error");
    }
  }

  async function stopWatching(watch: ListingWatch) {
    setArmingStop(null);
    try {
      const response = await fetch(`/api/ebay-watches/${encodeURIComponent(watch.id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error("stop");
      setWatches((current) => (current ?? []).filter((candidate) => candidate.id !== watch.id));
      toast.success(`Stopped watching “${watch.title}”.`);
    } catch {
      toast.error("That didn't stop — try again.");
    }
  }

  // Signed out: nothing to show — the wishlist's sign-in box is the call to action.
  if (signedOut) return null;

  const active = (watches ?? []).filter((watch) => watch.status === "active");
  const closed = (watches ?? []).filter((watch) => watch.status !== "active");

  return (
    <section aria-label="eBay listings you're watching" className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="font-serif text-2xl leading-none tracking-tight">eBay listings I&rsquo;m watching</h2>
        {watches !== null ? <span className="text-sm text-[#b3a694]">{active.length} active{closed.length > 0 ? ` · ${closed.length} ended` : ""}</span> : null}
      </div>
      <p className="mt-2 text-sm text-[#b3a694]">
        One auction each — these end with the auction. Your card watches below never end.
      </p>

      <form
        className="mt-4 flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (phase === "preview") void confirm();
          else if (phase !== "pulling" && phase !== "confirming") void pull();
        }}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="Paste an eBay listing link"
            aria-label="eBay listing link"
            className="h-11 min-w-0 flex-1 rounded-full border border-white/15 bg-[#14110e] px-4 text-base text-[#f3ecdf] placeholder:text-[#b3a694]/60 sm:text-sm"
          />
          <input
            value={max}
            onChange={(event) => setMax(event.target.value)}
            placeholder="Your max, e.g. $500 (optional)"
            aria-label="Your max bid (optional)"
            inputMode="decimal"
            className="h-11 w-full rounded-full border border-white/15 bg-[#14110e] px-4 text-base text-[#f3ecdf] placeholder:text-[#b3a694]/60 sm:w-56 sm:text-sm"
          />
          <Button type="submit" disabled={phase === "pulling" || phase === "confirming"} className="h-11 rounded-full">
            {phase === "pulling" ? "Pulling…" : phase === "preview" ? "Watch this listing" : "Pull the listing"}
          </Button>
        </div>

        {phase === "pulling" ? (
          <p className="text-sm text-[#b3a694]" role="status">
            Pulling that listing from eBay…
          </p>
        ) : null}

        {phase === "error" && formError ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-400/30 bg-red-400/10 px-3 py-2 text-sm text-red-200" role="alert">
            <span className="min-w-0 flex-1">{formError}</span>
            <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => void pull()}>
              Retry
            </Button>
          </div>
        ) : null}

        {phase === "preview" && preview ? (
          <div className="rounded-xl border border-[#d4a574]/40 bg-[#d4a574]/5 p-3 text-sm" role="status">
            <p className="font-medium text-[#f3ecdf]">Here&rsquo;s what I pulled:</p>
            <p className="mt-1 truncate text-[#f3ecdf]">“{preview.title}”</p>
            <p className="mt-1 text-[#b3a694]">
              {preview.isAuction ? `Current bid ${money(preview.currentPriceCents, preview.currency)}${preview.bidCount != null ? ` · ${preview.bidCount} bid${preview.bidCount === 1 ? "" : "s"}` : ""}` : `Buy It Now ${money(preview.currentPriceCents, preview.currency)}`}
              {preview.endsAt ? ` · ends ${new Date(preview.endsAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}
            </p>
            <p className="mt-1 text-[#b3a694]">
              {preview.cardName
                ? `Matched card: ${preview.cardName}${preview.gradeCompany && preview.grade ? ` · ${preview.gradeCompany} ${preview.grade}` : ""}`
                : "No card matched from the title — the watch still works, it just won't add a card watch."}
            </p>
            <div className="mt-3 flex gap-2">
              <Button type="submit" size="sm" className="rounded-full" disabled={phase === "confirming"}>
                {phase === "confirming" ? "Watching…" : "Watch this listing"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="rounded-full"
                onClick={() => {
                  setPreview(null);
                  setPhase("idle");
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </form>

      {loadError ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-white/15 px-3 py-2 text-sm text-[#b3a694]" role="alert">
          <span className="min-w-0 flex-1">{loadError}</span>
          <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      ) : watches === null ? (
        <p className="mt-4 text-sm text-[#b3a694]">Loading your watched listings…</p>
      ) : watches.length === 0 ? (
        <p className="mt-4 text-sm text-[#b3a694]">
          Nothing yet — paste a link above, or tell the bot in Discord: “watch this, I want to win it, my max is $500”.
        </p>
      ) : (
        <ListRows>
          {watches.map((watch) => (
            <ListRow key={watch.id}>
              {watch.imageUrl ? (
                // The eBay thumbnail by URL — never downloaded or stored.
                // next/image would route it through Vercel's optimizer (usage/cost);
                // the raw URL is the design here, as elsewhere for external thumbs.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={watch.imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-lg border border-white/10 object-cover" loading="lazy" />
              ) : (
                <ListRowTile label="eBay" />
              )}
              <ListRowBody>
                <ListRowTitle>
                  <a href={watch.listingUrl} target="_blank" rel="noreferrer" className="hover:underline">
                    {watch.title}
                  </a>
                </ListRowTitle>
                <ListRowMeta>
                  <StatusPill label={watch.status === "active" ? "watching" : "ended"} tone={watch.status === "active" ? "gold" : "muted"} />
                  {watch.status === "active" ? <TimeLeft endsAt={watch.endsAt} /> : null}
                  {watch.listedAt ? <ListRowMetaText>listed {formatDate(watch.listedAt)}</ListRowMetaText> : null}
                  {watch.cardName ? (
                    <ListRowMetaText>
                      {watch.cardName}
                      {watch.gradeCompany && watch.grade ? ` · ${watch.gradeCompany} ${watch.grade}` : ""}
                    </ListRowMetaText>
                  ) : null}
                  {watch.maxBidCents != null ? <ListRowMetaText>your max {money(watch.maxBidCents, watch.currency)}</ListRowMetaText> : null}
                  <ListRowMetaText>
                    <a href={watch.listingUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                      View on eBay
                    </a>
                  </ListRowMetaText>
                </ListRowMeta>
              </ListRowBody>
              <ListRowAside>
                <ListRowPrice>
                  {money(watch.currentPriceCents, watch.currency)}
                  {watch.bidCount != null && watch.bidCount > 0 ? <span className="ml-1 text-xs text-[#b3a694]">· {watch.bidCount} bid{watch.bidCount === 1 ? "" : "s"}</span> : null}
                </ListRowPrice>
                {watch.status === "active" ? (
                  armingStop === watch.id ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="rounded-full"
                      onClick={() => void stopWatching(watch)}
                      aria-label={`Confirm stop watching ${watch.title}`}
                    >
                      Stop watching?
                    </Button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setArmingStop(watch.id)}
                      aria-label={`Stop watching ${watch.title}`}
                      aria-pressed={false}
                      className="rounded-full p-3 text-[#c23b3b] hover:bg-white/5"
                    >
                      <Heart className="size-5 fill-[#c23b3b]" aria-hidden />
                    </button>
                  )
                ) : null}
              </ListRowAside>
            </ListRow>
          ))}
        </ListRows>
      )}
    </section>
  );
}
