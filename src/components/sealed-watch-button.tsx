"use client";

import { useEffect, useState } from "react";
import { RuneIcon } from "@/components/charsi-icons";

/**
 * Wishlist toggle for a sealed product (the watch itself). Adding the
 * product to the wishlist is what arms both alerts — "notify me on
 * new listings" and "notify me when one sells" are per-card switches
 * on the wishlist entry (the saved-search rework), so there is no
 * second watch system to wire here: a sealed entry is a watch, and
 * watching IS collecting — every observed sealed sale feeds the
 * sales database through the same hooks as a card sale.
 *
 * A sealed watch is one entry: kind "raw", printing "sealed", never
 * graded, never a cert.
 */
export function SealedWatchButton({ productId, productName }: { productId: string; productName: string }) {
  const [entryId, setEntryId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/wishlist", { credentials: "same-origin" });
        if (!response.ok) return;
        const data = (await response.json()) as { entries?: { id: string; cardId: string }[] };
        if (cancelled) return;
        const entry = (data.entries ?? []).find((candidate) => candidate.cardId === productId);
        setEntryId(entry ? entry.id : null);
      } catch {
        // Signed out or offline — the button stays usable; the POST
        // will surface the real error.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [productId]);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      if (entryId) {
        const response = await fetch(`/api/wishlist?id=${encodeURIComponent(entryId)}`, { method: "DELETE", credentials: "same-origin" });
        if (!response.ok) throw new Error("That didn’t save.");
        setEntryId(null);
      } else {
        const response = await fetch("/api/wishlist", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cardId: productId, kind: "raw", printing: "sealed" }),
        });
        const data = (await response.json().catch(() => null)) as { entries?: { id: string; cardId: string }[]; error?: string } | null;
        if (!response.ok) throw new Error(data?.error ?? "That didn’t save.");
        const entry = (data?.entries ?? []).find((candidate) => candidate.cardId === productId);
        if (!entry) throw new Error("That didn’t save.");
        setEntryId(entry.id);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn’t save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={toggle}
        disabled={loading || busy}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-[#d4a574]/40 px-5 text-sm font-medium text-[#f3ecdf] transition-colors hover:bg-[#d4a574]/10 disabled:opacity-50"
        aria-label={entryId ? `Stop watching ${productName}` : `Watch ${productName}`}
      >
        <RuneIcon className="size-4 shrink-0 text-[#d4a574]" />
        {loading ? "Checking your wishlist…" : entryId ? "Watching — tap to stop" : "Watch this product"}
      </button>
      <p className="text-xs text-[#b3a694]">
        Watching alerts you on new listings and new sales for this product. Set the two switches on your wishlist entry.
      </p>
      {error ? <p className="text-xs text-red-300">{error}</p> : null}
    </div>
  );
}
