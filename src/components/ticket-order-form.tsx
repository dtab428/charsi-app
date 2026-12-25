"use client";

import { useState } from "react";
import { Ticket } from "lucide-react";
import type { TicketCategory } from "@/lib/ticket-categories";

/**
 * The pre-filled order ticket form (?order= on /support/tickets):
 * the ticket is generated already filled with the exact order, and
 * the funnel branches by category — pick a category and the form
 * shows exactly what that category needs (photos of the card in
 * hand for not-as-described/damaged, tracking + address checks for
 * not-received). Photos upload to Blob at submit time; the returned
 * URLs ride along as hidden inputs so the server action creates the
 * ticket with its evidence attached.
 */
export type TicketOrderFormProps = {
  orderId: string;
  summary: {
    cardName: string;
    printLabel: string | null;
    condition: string | null;
    priceCents: number;
    date: string;
    status: string;
    carrier: string | null;
    trackingNumber: string | null;
    trackingStatusLabel: string;
    trackingUrl: string | null;
    deliveryStatus: string;
  };
  categories: { id: TicketCategory; label: string; hint: string; prompts: string[]; needsPhotos: boolean }[];
  createAction: (formData: FormData) => Promise<void>;
};

export function TicketOrderForm({ orderId, summary, categories, createAction }: TicketOrderFormProps) {
  const [category, setCategory] = useState<TicketCategory>("not_received");
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [photoState, setPhotoState] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const selected = categories.find((entry) => entry.id === category) ?? categories[0];

  async function onPhotosPicked(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setPhotoState(null);
    try {
      const form = new FormData();
      for (const file of Array.from(files).slice(0, 4)) form.append("photos", file);
      const response = await fetch("/api/tickets/photos", { method: "POST", body: form });
      const body = (await response.json().catch(() => null)) as { urls?: unknown; error?: unknown } | null;
      if (!response.ok || !body || !Array.isArray(body.urls)) {
        setPhotoState(typeof body?.error === "string" ? body.error : "Those photos didn’t upload. Try again.");
        return;
      }
      const urls = body.urls.filter((url): url is string => typeof url === "string");
      setPhotoUrls((current) => [...current, ...urls].slice(0, 4));
    } catch {
      setPhotoState("Those photos didn’t upload. Try again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <form action={createAction} className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <input type="hidden" name="orderId" value={orderId} />
      {photoUrls.map((url) => (
        <input key={url} type="hidden" name="photoUrls" value={url} />
      ))}
      <div className="rounded-xl border border-white/10 bg-[#14110e] p-3 text-sm">
        <p className="text-[#f3ecdf]">
          {summary.cardName}
          {summary.printLabel ? ` · ${summary.printLabel}` : ""}
          {summary.condition ? ` · ${summary.condition}` : ""} — ${(summary.priceCents / 100).toFixed(2)}
        </p>
        <p className="mt-1 text-[#b3a694]">
          Ordered {summary.date} · {summary.deliveryStatus}
        </p>
        {summary.trackingNumber ? (
          <p className="mt-1 text-[#b3a694]">
            {summary.carrier ?? "Carrier not recorded"} · tracking {summary.trackingNumber} · {summary.trackingStatusLabel}
            {summary.trackingUrl ? (
              <>
                {" · "}
                <a href={summary.trackingUrl} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                  Track it
                </a>
              </>
            ) : null}
          </p>
        ) : (
          <p className="mt-1 text-[#b3a694]">No carrier or tracking recorded for this order.</p>
        )}
        <p className="mt-1 text-[#b3a694]">This is already filled in on the ticket — support sees it without looking anything up.</p>
      </div>

      <fieldset>
        <legend className="mb-2 text-sm text-[#f3ecdf]">What’s wrong with this order?</legend>
        <div className="flex flex-col gap-2">
          {categories.map((entry) => (
            <label key={entry.id} className="flex cursor-pointer items-start gap-2 text-sm">
              <input
                type="radio"
                name="category"
                value={entry.id}
                checked={category === entry.id}
                onChange={() => setCategory(entry.id)}
                className="mt-1 accent-[#d4a574]"
              />
              <span>
                <span className="text-[#f3ecdf]">{entry.label}</span>
                <span className="block text-[#b3a694]">{entry.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {selected ? (
        <div className="rounded-xl border border-white/10 bg-[#14110e] p-3 text-sm">
          <p className="text-[#f3ecdf]">To move this along, support will need:</p>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-[#b3a694]">
            {selected.prompts.map((prompt) => (
              <li key={prompt}>{prompt}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <label className="flex flex-col gap-1 text-sm text-[#f3ecdf]">
        Tell us what happened
        <textarea name="message" maxLength={1000} required rows={4} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf]" />
      </label>

      <div className="flex flex-col gap-1 text-sm">
        <span className="text-[#f3ecdf]">
          Photos of the item as received {selected?.needsPhotos ? "(needed for this category)" : "(optional — helps a lot for condition disputes)"}
        </span>
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          disabled={uploading}
          onChange={(event) => {
            void onPhotosPicked(event.target.files);
            event.target.value = "";
          }}
          className="text-sm text-[#b3a694]"
        />
        {uploading ? <span className="text-[#b3a694]">Uploading…</span> : null}
        {photoState ? <span className="text-[#ecd0ab]">{photoState}</span> : null}
        {photoUrls.length > 0 ? (
          <span className="text-[#b3a694]">
            {photoUrls.length} photo{photoUrls.length === 1 ? "" : "s"} attached — they’ll go on the ticket.
          </span>
        ) : null}
      </div>

      <label className="flex cursor-pointer items-start gap-2 text-sm text-[#f3ecdf]">
        <input type="checkbox" name="discordDm" value="yes" className="mt-1 accent-[#d4a574]" />
        <span>
          Keep me updated in Discord
          <span className="block text-[#b3a694]">The Charsi bot DMs you a link to this ticket when it opens, and again when support replies.</span>
        </span>
      </label>

      <div>
        <button type="submit" className="inline-flex items-center gap-1.5 rounded-full bg-[#d4a574] px-4 py-2 text-sm font-medium text-[#14110e] hover:bg-[#ecd0ab] disabled:opacity-50" disabled={uploading}>
          <Ticket className="size-4 shrink-0" aria-hidden />
          Open ticket
        </button>
      </div>
    </form>
  );
}
