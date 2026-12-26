"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ImagePlus, ScanText, Tag } from "lucide-react";
import { CardPicture } from "@/components/card-picture";
import { PhotoOrderGrid } from "@/components/listing-photo-grid";
import { finishOf, releaseYear } from "@/lib/format";
import { AUCTION_DURATIONS, DEFAULT_AUCTION_DURATION_DAYS } from "@/lib/auctions";
import { dollarsToCents, MAX_LISTING_PHOTOS } from "@/lib/marketplace";
import { isListingPhotoFile, LISTING_PHOTO_INPUT_ACCEPT, movePhoto, remainingPhotoSlots, UNCONVERTIBLE_PHOTO_ERROR } from "@/lib/listing-photos";
import { formatPhotoFeedback, preparePhotoFile, preparePhotoFileDetailed } from "@/lib/photo-compress";
import { printingName } from "@/lib/printing";
import { WEAR_LABEL, WEARS, isWear, type Wear } from "@/lib/wear";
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
  /** The slab's cert number, when the collection entry has one. */
  certNumber?: string | null;
  /** Official slab photos resolved from the cert, cached on the entry. */
  slabPhotos?: string[];
};

export function ListCopyForm({ entry, card }: { entry: ListableEntry; card: PublicCard }) {
  const [price, setPrice] = useState("");
  const [listingType, setListingType] = useState<"fixed" | "auction">("fixed");
  const [startingBid, setStartingBid] = useState("");
  const [durationDays, setDurationDays] = useState<number>(DEFAULT_AUCTION_DURATION_DAYS);
  const [notes, setNotes] = useState("");
  const [quantity, setQuantity] = useState(1);
  /**
   * Photos in display order — the seller's uploads and the slab photos
   * inherited from the cert lookup, in one list, so either can be
   * moved first. The first photo is the cover. Uploads carry their
   * File (uploaded at submit, in grid order); slab photos carry their
   * URL, which the API merges back in the same order — mergePhotos
   * dedups first-occurrence, so a slab URL already in photoUrls keeps
   * its grid position. One object per photo, never parallel arrays,
   * so a reorder moves the file and its preview together and any
   * per-photo state keyed by the id follows the photo.
   */
  const [photos, setPhotos] = useState<{ id: string; src: string; file: File | null; caption: string }[]>(() =>
    (entry.slabPhotos ?? []).map((url) => ({ id: `slab:${url}`, src: url, file: null, caption: "Slab photo" })),
  );
  const [photoFeedback, setPhotoFeedback] = useState<string | null>(null);
  const [cert, setCert] = useState(entry.certNumber ?? "");
  const [wear, setWear] = useState<Wear | "">(isWear(entry.wear) ? (entry.wear as Wear) : "");
  const [ocrState, setOcrState] = useState<"idle" | "reading" | "found" | "missed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const finish = finishOf(entry.printing);
  const graded = entry.kind === "graded" && entry.company && entry.grade;
  const condition = graded ? `${entry.company} ${entry.grade}` : isWear(entry.wear) ? WEAR_LABEL[entry.wear] : wear ? WEAR_LABEL[wear] : "Raw";
  const needsCondition = entry.kind === "raw" && !isWear(entry.wear);
  const photoCount = photos.length;
  /** The first upload in grid order — the cert reader reads off the cover when it can. */
  const firstUpload = photos.find((photo) => photo.file)?.file ?? null;

  async function readCertFromPhoto(photo: File) {
    if (!graded || !entry.company || cert.trim() !== "") return;
    setOcrState("reading");
    const form = new FormData();
    // A phone photo is usually over the OCR route's 700 KB cap — shrink
    // it on-device first so the cert read works instead of missing.
    form.append("image", await preparePhotoFile(photo));
    form.append("company", entry.company);
    try {
      const response = await fetch("/api/ocr", { method: "POST", body: form });
      const payload = (await response.json()) as { certNumber?: string | null };
      if (response.ok && payload.certNumber) {
        setCert(payload.certNumber);
        setOcrState("found");
        toast("Cert number read from the photo — check it before listing.");
      } else {
        setOcrState("missed");
      }
    } catch {
      setOcrState("missed");
    }
  }

  async function addPhotos(picked: FileList | null) {
    if (!picked) return;
    const next: { id: string; src: string; file: File; caption: string }[] = [];
    // Slots left after every photo already in the grid — uploads plus
    // inherited slab photos — so a graded copy with slab photos can't
    // be pushed past 6 total.
    const remaining = remainingPhotoSlots(photoCount);
    const notes: string[] = [];
    for (const file of [...picked]) {
      if (next.length >= remaining) {
        setError(`At most ${MAX_LISTING_PHOTOS} photos per listing.`);
        break;
      }
      // A phone photo is usually 1–4 MB, and iPhones shoot HEIC — shrink
      // it on-device to a high-quality WebP that fits the 700 KB cap
      // instead of rejecting it outright. A photo no browser here can
      // convert gets the specific message, never the cap message.
      const { file: prepared, detail } = await preparePhotoFileDetailed(file);
      if (!isListingPhotoFile(prepared)) {
        setError(detail.outcome === "unconvertible" ? UNCONVERTIBLE_PHOTO_ERROR : "Each photo must be a JPEG, PNG, or WebP under 700 KB.");
        continue;
      }
      const note = formatPhotoFeedback(detail);
      if (note) notes.push(note);
      next.push({ id: crypto.randomUUID(), src: URL.createObjectURL(prepared), file: prepared, caption: "Your photo" });
    }
    if (next.length > 0) {
      setError(null);
      if (notes.length > 0) setPhotoFeedback(notes.join(" · "));
      setPhotos((current) => [...current, ...next]);
      void readCertFromPhoto(next[0]?.file as File);
    }
    if (fileInput.current) fileInput.current.value = "";
  }

  function removePhoto(id: string) {
    setPhotos((current) => {
      const removed = current.find((photo) => photo.id === id);
      if (removed?.file) URL.revokeObjectURL(removed.src);
      const kept = current.filter((photo) => photo.id !== id);
      if (kept.length === 0) setPhotoFeedback(null);
      return kept;
    });
  }

  function movePhotos(from: number, to: number) {
    setPhotos((current) => movePhoto(current, from, to));
  }

  /**
   * Upload the seller's own photos in grid order and return the whole
   * grid as URLs, in grid order — slab photos are already URLs, so
   * they slot into their grid positions. The upload route answers
   * urls in file order, so the first photo stays the cover.
   */
  async function uploadPhotos(): Promise<string[] | null> {
    const uploads = photos.filter((photo) => photo.file);
    if (uploads.length === 0) return photos.map((photo) => photo.src);
    const form = new FormData();
    for (const photo of uploads) form.append("photos", photo.file as File);
    const response = await fetch("/api/listings/photos", { method: "POST", body: form });
    const payload = (await response.json()) as { error?: string; urls?: string[] };
    if (!response.ok || !payload.urls || payload.urls.length !== uploads.length) {
      setError(payload.error ?? "Those photos didn’t upload.");
      return null;
    }
    let uploaded = 0;
    return photos.map((photo) => (photo.file ? (payload.urls?.[uploaded++] as string) : photo.src));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    // Fixed listings take a price; auctions take a starting bid (the
    // price is mirrored from it server-side, never an ask).
    const amountCents = dollarsToCents(listingType === "auction" ? startingBid : price);
    if (amountCents === null) {
      setError(
        listingType === "auction"
          ? "Enter a starting bid between $0.50 and $100,000, like 12.50."
          : "Enter a price between $0.50 and $100,000, like 12.50.",
      );
      return;
    }
    if (photoCount === 0) {
      setError("Add at least one photo of the actual card or slab.");
      return;
    }
    if (needsCondition && !wear) {
      setError("Pick a condition for this raw card.");
      return;
    }
    setBusy(true);
    setError(null);
    const photoUrls = await uploadPhotos();
    if (photoUrls === null) {
      setBusy(false);
      return;
    }
    const response = await fetch("/api/listings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        collectionEntryId: entry.id,
        ...(listingType === "auction"
          ? { listingType: "auction", startingBidCents: amountCents, durationDays }
          : { priceCents: amountCents }),
        quantity,
        notes,
        photoUrls,
        certNumber: graded ? cert.trim() || undefined : undefined,
        wear: needsCondition ? wear || undefined : undefined,
      }),
    });
    const payload = (await response.json()) as { error?: string; url?: string };
    if (!response.ok) {
      setError(payload.error ?? "That didn’t save.");
      setBusy(false);
      return;
    }
    toast.success("Listed.");
    router.push(payload.url ?? "/listings");
  }

  const typeButton = (active: boolean) =>
    `rounded-full border px-3 py-1.5 text-sm ${active ? "border-[#d4a574] bg-[#d4a574] font-medium text-[#1c1814]" : "border-white/15 text-[#f3ecdf] hover:border-white/30"}`;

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

      <div className="flex flex-col gap-2">
        <span className="text-sm text-[#b3a694]">
          Photos of the actual card or slab <span className="text-[#f3ecdf]">(required — {photoCount} of {MAX_LISTING_PHOTOS})</span>
        </span>
        {entry.slabPhotos && entry.slabPhotos.length > 0 ? (
          <p className="text-xs leading-relaxed text-[#b3a694]">
            {entry.slabPhotos.length} slab {entry.slabPhotos.length === 1 ? "photo" : "photos"} from the {entry.company} cert lookup {entry.slabPhotos.length === 1 ? "is" : "are"} in the
            grid below — no re-upload needed. The first photo is the cover, so put the shot you want buyers to see first at the front.
          </p>
        ) : null}
        <PhotoOrderGrid
          items={photos.map((photo) => ({ id: photo.id, src: photo.src, caption: photo.caption }))}
          onMove={movePhotos}
          onRemove={removePhoto}
        />
        <div>
          <input
            ref={fileInput}
            type="file"
            accept={LISTING_PHOTO_INPUT_ACCEPT}
            multiple
            className="sr-only"
            onChange={(event) => void addPhotos(event.target.files)}
          />
          <Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={photoCount >= MAX_LISTING_PHOTOS}>
            <ImagePlus className="size-4 shrink-0" aria-hidden />
            {photos.length === 0 ? "Add photos" : "Add more photos"}
          </Button>
          <p className="mt-1.5 text-xs text-[#b3a694]">
            iPhone photos (HEIC) welcome — big photos are converted on your device to a high-quality WebP that fits. Buyers see your photos, not the
            catalog picture.
          </p>
          {photoFeedback ? <p className="mt-1 text-xs text-[#f3ecdf]">{photoFeedback}</p> : null}
        </div>
      </div>

      {graded ? (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-[#b3a694]">Cert number {entry.certNumber ? "(from your collection)" : "(optional — read from a slab photo or type it)"}</span>
          <span className="flex items-center gap-2">
            <input
              value={cert}
              onChange={(event) => {
                setCert(event.target.value);
                setOcrState("idle");
              }}
              inputMode="text"
              autoCapitalize="characters"
              placeholder={entry.company === "TAG" ? "P1234567" : "12345678"}
              className="h-10 w-48 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
            />
            {firstUpload && cert.trim() === "" ? (
              <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={ocrState === "reading"} onClick={() => void readCertFromPhoto(firstUpload)}>
                <ScanText className="size-4 shrink-0" aria-hidden />
                {ocrState === "reading" ? "Reading…" : "Read cert from photo"}
              </Button>
            ) : null}
          </span>
          {ocrState === "found" ? <span className="text-xs text-[#f3ecdf]">Read from the photo — check it matches the slab.</span> : null}
          {ocrState === "missed" ? <span className="text-xs text-[#b3a694]">Couldn’t read a cert off that photo. Type it in, or try a closer shot of the label.</span> : null}
        </label>
      ) : null}

      {needsCondition ? (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-[#b3a694]">Condition (required for raw cards)</span>
          <select value={wear} onChange={(event) => setWear(event.target.value as Wear)} className="h-10 w-56 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none focus:border-[#f0d7a4]">
            <option value="">Pick a condition</option>
            {WEARS.map((option) => (
              <option key={option} value={option}>
                {WEAR_LABEL[option]}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="flex flex-col gap-2">
        <span className="text-sm text-[#b3a694]">How to sell it</span>
        <div className="flex gap-2" role="group" aria-label="Listing type">
          <button type="button" aria-pressed={listingType === "fixed"} onClick={() => setListingType("fixed")} className={typeButton(listingType === "fixed")}>
            Fixed price
          </button>
          <button type="button" aria-pressed={listingType === "auction"} onClick={() => setListingType("auction")} className={typeButton(listingType === "auction")}>
            Auction
          </button>
        </div>
        {listingType === "auction" ? (
          <p className="text-xs leading-relaxed text-[#b3a694]">
            Buyers bid against each other and the highest bid wins when time runs out. No reserve, no Buy It Now — and bids are binding, so you can’t
            cancel once the first bid lands.
          </p>
        ) : null}
      </div>

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-[#b3a694]">{listingType === "auction" ? "Starting bid (USD)" : "Price (USD)"}</span>
        <span className="flex items-center gap-2">
          <span className="text-[#b3a694]">$</span>
          <input
            value={listingType === "auction" ? startingBid : price}
            onChange={(event) => (listingType === "auction" ? setStartingBid(event.target.value) : setPrice(event.target.value))}
            inputMode="decimal"
            placeholder="12.50"
            className="h-10 w-40 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
          />
        </span>
      </label>

      {listingType === "auction" ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm text-[#b3a694]">Auction length</span>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Auction length">
            {AUCTION_DURATIONS.map((days) => (
              <button key={days} type="button" aria-pressed={durationDays === days} onClick={() => setDurationDays(days)} className={typeButton(durationDays === days)}>
                {days} {days === 1 ? "day" : "days"}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {entry.quantity > 1 && listingType === "fixed" ? (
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
          <Tag className="size-4 shrink-0" aria-hidden />
          {busy ? "Listing…" : listingType === "auction" ? "Start auction" : "List this copy"}
        </Button>
      </div>
    </form>
  );
}
