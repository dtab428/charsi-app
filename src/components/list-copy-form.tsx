"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CardPicture } from "@/components/card-picture";
import { finishOf, releaseYear } from "@/lib/format";
import { dollarsToCents } from "@/lib/marketplace";
import { printingName } from "@/lib/printing";
import { WEAR_LABEL, isWear } from "@/lib/wear";
import type { PublicCard } from "@/lib/types";

export type ListableEntry = {
  id: string;
  cardId: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  printing: string | null;
  wear: string | null;
  quantity: number;
};

export function ListCopyForm({ entry, card }: { entry: ListableEntry; card: PublicCard }) {
  const [price, setPrice] = useState("");
  const [notes, setNotes] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const finish = finishOf(entry.printing);
  const condition =
    entry.kind === "graded" && entry.company && entry.grade ? `${entry.company} ${entry.grade}` : isWear(entry.wear) ? WEAR_LABEL[entry.wear] : "Raw";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const priceCents = dollarsToCents(price);
    if (priceCents === null) {
      setError("Enter a price between $0.50 and $100,000, like 12.50.");
      return;
    }
    setBusy(true);
    setError(null);
    const response = await fetch("/api/listings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ collectionEntryId: entry.id, priceCents, quantity, notes }),
    });
    const payload = (await response.json()) as { error?: string; url?: string };
    if (!response.ok) {
      setError(payload.error ?? "That didn’t save.");
      setBusy(false);
      return;
    }
    toast("Listed.");
    router.push(payload.url ?? "/listings");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 sm:p-6">
      <div className="flex gap-4">
        <CardPicture src={card.large} alt={card.name} finish={finish} width={120} height={168} className="w-20 shrink-0 sm:w-24" />
        <div className="min-w-0">
          <p className="font-serif text-2xl leading-tight">{card.name}</p>
          <p className="mt-1 text-xs text-[#b3a694]">
            {[card.setName, releaseYear(card.releaseDate), card.printedTotal ? `${card.number}/${card.printedTotal}` : card.number, entry.printing ? printingName(entry.printing) : ""]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="mt-2">
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium text-[#f3ecdf]">{condition}</span>
          </p>
          <p className="mt-2 text-xs text-[#b3a694]">
            Listing one exact print: the buyer gets this copy, this printing, this condition. The copy stays in your collection until it sells — inventory
            reservation arrives in a later slice.
          </p>
        </div>
      </div>

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-[#b3a694]">Price (USD)</span>
        <span className="flex items-center gap-2">
          <span className="text-[#b3a694]">$</span>
          <input
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            inputMode="decimal"
            placeholder="12.50"
            className="h-10 w-40 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
          />
        </span>
      </label>

      {entry.quantity > 1 ? (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-[#b3a694]">Copies to list (you hold {entry.quantity})</span>
          <input
            type="number"
            min={1}
            max={entry.quantity}
            value={quantity}
            onChange={(event) => setQuantity(Number(event.target.value))}
            className="h-10 w-24 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none focus:border-[#f0d7a4]"
          />
        </label>
      ) : null}

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-[#b3a694]">Notes for the buyer (optional, 500 characters)</span>
        <textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={3}
          maxLength={500}
          placeholder="Anything about this exact copy — centering, whitening, where it came from."
          className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
        />
      </label>

      {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? "Listing…" : "List this copy"}
        </Button>
      </div>
    </form>
  );
}
