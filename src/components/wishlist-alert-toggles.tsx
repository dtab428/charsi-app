"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertToggles, type Entry } from "@/components/collection";
import { printingName } from "@/lib/printing";
import { WEAR_LABEL, isWear } from "@/lib/wear";

/**
 * Wishlist alerts on the card page (Dec 25, ~02:46am — the wishlist is
 * the only watch now that saved searches are gone). When this card is
 * wishlisted, each wishlisted copy gets its two plain toggles —
 * "notify me on new listings" / "notify me when one sells" — right
 * under the save button, so the watch is configured where the card
 * is. Nothing renders when the card is not wishlisted yet. Refreshes
 * when a wishlist save lands (AddToCollection dispatches
 * `charsi:wishlist-changed` after a successful save).
 */
export function WishlistAlertToggles({ cardId }: { cardId: string }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/wishlist");
      if (!response.ok) {
        setEntries([]);
        return;
      }
      const payload = (await response.json()) as { entries?: Entry[] };
      setEntries((payload.entries ?? []).filter((entry) => entry.cardId === cardId));
    } catch {
      setEntries([]);
    }
  }, [cardId]);

  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener("charsi:wishlist-changed", refresh);
    return () => window.removeEventListener("charsi:wishlist-changed", refresh);
  }, [load]);

  if (!entries || entries.length === 0) return null;
  return (
    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <p className="text-[10px] tracking-[0.14em] text-[#b3a694] uppercase">Wishlist alerts</p>
      <p className="mt-1 text-xs leading-relaxed text-[#b3a694]">You’re watching this card — tell Charsi when to ping you about each copy.</p>
      {entries.map((entry) => (
        <div key={entry.id} className="mt-2 border-t border-white/10 pt-2 first:border-t-0 first:pt-0">
          <p className="text-xs font-medium text-[#f3ecdf]">
            {entry.kind === "graded" ? `${entry.company} ${entry.grade}` : isWear(entry.wear) ? WEAR_LABEL[entry.wear] : "Raw"}
            {entry.printing ? ` · ${printingName(entry.printing)}` : ""}
          </p>
          <AlertToggles entry={entry} endpoint="/api/wishlist" onSaved={(next) => setEntries(next.filter((candidate) => candidate.cardId === cardId))} />
        </div>
      ))}
    </div>
  );
}
