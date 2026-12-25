"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Gift } from "lucide-react";

/**
 * Create a giveaway (slice 15). The prize is one of the seller's own
 * listings; the title defaults to the listing's card name. The end
 * date is optional — blank means entries stay open until the draw.
 */
export function GiveawayForm({ listings }: { listings: { id: string; label: string }[] }) {
  const router = useRouter();
  const [listingId, setListingId] = useState(listings[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!listingId) {
      setError("Pick one of your listings as the prize.");
      return;
    }
    setBusy(true);
    const response = await fetch("/api/seller/giveaways", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ listingId, title: title.trim() || undefined, endsAt: endsAt || null }),
    });
    const payload = (await response.json()) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setError(payload.error ?? "That didn’t save.");
      return;
    }
    toast.success("Giveaway created.");
    setTitle("");
    setEndsAt("");
    router.refresh();
  }

  if (listings.length === 0) {
    return <p className="text-sm text-[#b3a694]">List something first — a giveaway needs one of your listings as the prize.</p>;
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
          Prize listing
          <select
            value={listingId}
            onChange={(event) => setListingId(event.target.value)}
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none focus:border-[#ecd0ab]"
          >
            {listings.map((listing) => (
              <option key={listing.id} value={listing.id}>
                {listing.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
          Title (optional — defaults to the card)
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Win this card"
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#ecd0ab]"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-[#f3ecdf]">
          Ends (optional)
          <input
            type="date"
            value={endsAt}
            onChange={(event) => setEndsAt(event.target.value)}
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none focus:border-[#ecd0ab]"
          />
        </label>
      </div>
      <p className="text-sm text-[#b3a694]">
        One entry per person. When you draw, the winner is picked at random from all the entries and recorded — no re-draws.
      </p>
      {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
      <div>
        <Button type="submit" size="sm" className="gap-1.5" disabled={busy}>
          <Gift className="size-4 shrink-0" aria-hidden />
          {busy ? "Creating…" : "Create giveaway"}
        </Button>
      </div>
    </form>
  );
}
