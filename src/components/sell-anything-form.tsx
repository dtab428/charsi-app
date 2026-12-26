"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ImagePlus, Tag } from "lucide-react";
import { dollarsToCents, MAX_LISTING_PHOTOS } from "@/lib/marketplace";
import { isListingPhotoFile, LISTING_PHOTO_INPUT_ACCEPT, remainingPhotoSlots, UNCONVERTIBLE_PHOTO_ERROR } from "@/lib/listing-photos";
import { formatPhotoFeedback, preparePhotoFileDetailed } from "@/lib/photo-compress";
import { uploadListingPhotos } from "@/lib/listing-photo-upload";
import { fulfillmentForProductType, PRODUCT_TYPE_LABELS, type ProductType } from "@/lib/product-types";

const NON_CARD_TYPES: ProductType[] = ["digital_download", "license_key", "physical_item", "service"];

/**
 * Sell something that isn't a card (slice 14, spec §16.3): a digital
 * download, a license key, a physical item, or a service. Same
 * checkout, same storefront — the form gains a product-type picker
 * with the right fields per type, and posts to the same POST
 * /api/listings as the card form, with source 'charsi' + origin
 * 'manual' (§21). No collection entry is involved: these are not
 * cards, so there is nothing to match against.
 *
 * The license key / download link is sent once, over the seller's own
 * session, and stored server-side — it is never rendered back into
 * this form, never shown on the listing, and only delivered to the
 * buyer after payment confirms.
 */
export function SellAnythingForm() {
  const [productType, setProductType] = useState<ProductType>("digital_download");
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [notes, setNotes] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [downloadUrl, setDownloadUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const [licenseKey, setLicenseKey] = useState("");
  const [shippingNotes, setShippingNotes] = useState("");
  const [serviceIncludes, setServiceIncludes] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [photoFeedback, setPhotoFeedback] = useState<string | null>(null);
  const [photoUploadFailed, setPhotoUploadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const fulfillment = fulfillmentForProductType(productType);

  async function addPhotos(picked: FileList | null) {
    if (!picked) return;
    const next: File[] = [];
    const nextPreviews: string[] = [];
    const remaining = remainingPhotoSlots(files.length);
    const notes: string[] = [];
    for (const file of [...picked]) {
      if (next.length >= remaining) {
        setError(`At most ${MAX_LISTING_PHOTOS} photos per listing.`);
        break;
      }
      // A phone photo is usually 1–4 MB, and iPhones shoot HEIC — shrink
      // it on-device to a high-quality WebP that fits the 700 KB cap
      // instead of rejecting it outright.
      const { file: prepared, detail } = await preparePhotoFileDetailed(file);
      if (!isListingPhotoFile(prepared)) {
        setError(detail.outcome === "unconvertible" ? UNCONVERTIBLE_PHOTO_ERROR : "Each photo must be a JPEG, PNG, or WebP under 700 KB.");
        continue;
      }
      const note = formatPhotoFeedback(detail);
      if (note) notes.push(note);
      next.push(prepared);
      nextPreviews.push(URL.createObjectURL(prepared));
    }
    if (next.length > 0) {
      setError(null);
      setPhotoUploadFailed(false);
      if (notes.length > 0) setPhotoFeedback(notes.join(" · "));
      setFiles((current) => [...current, ...next]);
      setPreviews((current) => [...current, ...nextPreviews]);
    }
    if (fileInput.current) fileInput.current.value = "";
  }

  function removePhoto(index: number) {
    setFiles((current) => {
      const kept = current.filter((_, i) => i !== index);
      if (kept.length === 0) setPhotoFeedback(null);
      return kept;
    });
    setPreviews((current) => {
      const url = current[index];
      if (url) URL.revokeObjectURL(url);
      return current.filter((_, i) => i !== index);
    });
  }

  async function uploadPhotos(): Promise<string[] | null> {
    if (files.length === 0) return [];
    const results = await uploadListingPhotos(files);
    const failed = results.find((result) => !result.ok);
    if (failed) {
      // The conversion line must not sit next to the failure for the
      // same photos — the upload failed even though the conversion
      // worked, and the reason is what the user needs to see.
      setPhotoFeedback(null);
      setPhotoUploadFailed(true);
      setError(failed.message);
      return null;
    }
    return results.filter((result) => result.ok).map((result) => result.url);
  }

  function productDetails() {
    if (productType === "digital_download") return { downloadUrl: downloadUrl.trim(), fileName: fileName.trim() || undefined };
    if (productType === "license_key") return { licenseKey: licenseKey.trim() };
    if (productType === "physical_item") return { shippingNotes: shippingNotes.trim() || undefined };
    return { serviceIncludes: serviceIncludes.trim() };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (title.trim() === "") {
      setError("Give it a title — up to 120 characters.");
      return;
    }
    const amountCents = dollarsToCents(price);
    if (amountCents === null) {
      setError("Enter a price between $0.50 and $100,000, like 12.50.");
      return;
    }
    if (productType === "digital_download" && downloadUrl.trim() === "") {
      setError("Add the download link for the file — an https URL.");
      return;
    }
    if (productType === "license_key" && licenseKey.trim() === "") {
      setError("Add the license key.");
      return;
    }
    if (productType === "service" && serviceIncludes.trim() === "") {
      setError("Say plainly what the buyer gets.");
      return;
    }
    setBusy(true);
    setError(null);
    setPhotoUploadFailed(false);
    const photoUrls = await uploadPhotos();
    if (photoUrls === null) {
      setBusy(false);
      return;
    }
    const response = await fetch("/api/listings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        productType,
        title: title.trim(),
        priceCents: amountCents,
        quantity: productType === "physical_item" ? quantity : 1,
        notes,
        photoUrls,
        productDetails: productDetails(),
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
  const inputClass = "h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]";

  return (
    <form onSubmit={submit} className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 sm:p-6">
      <div className="flex flex-col gap-2">
        <span className="text-sm text-[#b3a694]">What are you selling?</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Product type">
          {NON_CARD_TYPES.map((type) => (
            <button key={type} type="button" aria-pressed={productType === type} onClick={() => setProductType(type)} className={typeButton(productType === type)}>
              {PRODUCT_TYPE_LABELS[type]}
            </button>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-[#b3a694]">{fulfillment.buyerLine}</p>
      </div>

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-[#b3a694]">Title (required, up to 120 characters)</span>
        <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} placeholder="e.g. Deck-building guide (PDF)" className={inputClass} />
      </label>

      {productType === "digital_download" ? (
        <>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-[#b3a694]">Download link (required — https)</span>
            <input
              value={downloadUrl}
              onChange={(event) => setDownloadUrl(event.target.value)}
              inputMode="url"
              placeholder="https://…"
              className={inputClass}
            />
            <span className="text-xs text-[#b3a694]">The buyer only sees this link on their order, after payment confirms. It never appears on the listing.</span>
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-[#b3a694]">File name (optional)</span>
            <input value={fileName} onChange={(event) => setFileName(event.target.value)} maxLength={120} placeholder="guide.pdf" className={inputClass} />
          </label>
        </>
      ) : null}

      {productType === "license_key" ? (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-[#b3a694]">License key (required)</span>
          <input
            value={licenseKey}
            onChange={(event) => setLicenseKey(event.target.value)}
            autoComplete="off"
            placeholder="XXXX-XXXX-XXXX"
            className={inputClass}
          />
          <span className="text-xs text-[#b3a694]">The buyer only sees this key on their order, after payment confirms. It never appears on the listing.</span>
        </label>
      ) : null}

      {productType === "physical_item" ? (
        <>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-[#b3a694]">Shipping notes (optional)</span>
            <input
              value={shippingNotes}
              onChange={(event) => setShippingNotes(event.target.value)}
              maxLength={500}
              placeholder="Ships in a bubble mailer within 2 days."
              className={inputClass}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-[#b3a694]">Quantity</span>
            <input
              type="number"
              min={1}
              max={99}
              value={quantity}
              onChange={(event) => setQuantity(Math.max(1, Math.min(99, Number(event.target.value) || 1)))}
              className="h-10 w-24 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none focus:border-[#f0d7a4]"
            />
          </label>
        </>
      ) : null}

      {productType === "service" ? (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-[#b3a694]">What the buyer gets (required — say it plainly)</span>
          <textarea
            value={serviceIncludes}
            onChange={(event) => setServiceIncludes(event.target.value)}
            rows={3}
            maxLength={500}
            placeholder="One hour of deck-building help over Discord, at a time we agree after payment."
            className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
          />
        </label>
      ) : null}

      <div className="flex flex-col gap-2">
        <span className="text-sm text-[#b3a694]">
          Photos <span className="text-[#f3ecdf]">(optional — {files.length} of {MAX_LISTING_PHOTOS})</span>
        </span>
        {previews.length > 0 ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {previews.map((url, index) => (
              <div key={url} className="relative overflow-hidden rounded-lg bg-[#2a241e]">
                <img src={url} alt={`Upload ${index + 1}`} className="aspect-[3/4] w-full object-cover" />
                <button
                  type="button"
                  onClick={() => removePhoto(index)}
                  aria-label={`Remove photo ${index + 1}`}
                  className="absolute top-1 right-1 rounded-full bg-black/70 px-2 py-0.5 text-xs text-white"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <div>
          <input
            ref={fileInput}
            type="file"
            accept={LISTING_PHOTO_INPUT_ACCEPT}
            multiple
            className="sr-only"
            onChange={(event) => void addPhotos(event.target.files)}
          />
          <Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={files.length >= MAX_LISTING_PHOTOS}>
            <ImagePlus className="size-4 shrink-0" aria-hidden />
            {files.length === 0 ? "Add photos" : "Add more photos"}
          </Button>
          <p className="mt-1.5 text-xs text-[#b3a694]">
            iPhone photos (HEIC) welcome — big photos are converted on your device to a high-quality WebP that fits. A download or a service may have
            no photo at all.
          </p>
          {photoFeedback ? <p className="mt-1 text-xs text-[#f3ecdf]">{photoFeedback}</p> : null}
        </div>
      </div>

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-[#b3a694]">Price (USD)</span>
        <span className="flex items-center gap-2">
          <span className="text-[#b3a694]">$</span>
          <input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" placeholder="12.50" className="h-10 w-40 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]" />
        </span>
      </label>

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-[#b3a694]">Notes for the buyer (optional, 500 characters)</span>
        <textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={3}
          maxLength={500}
          placeholder="Anything the buyer should know before paying."
          className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
        />
      </label>

      {error ? (
        <p className="text-sm text-[#e8a0a0]">{photoUploadFailed ? <span className="charsi-shimmer-attention">{error}</span> : error}</p>
      ) : null}
      <div>
        <Button type="submit" disabled={busy}>
          <Tag className="size-4 shrink-0" aria-hidden />
          {busy ? "Listing…" : "List it"}
        </Button>
      </div>
    </form>
  );
}

/**
 * The /listings/new picker when no collection entry was chosen: a card
 * listing starts from the seller's collection (so it can never
 * describe a card they don't hold); anything else starts here, in the
 * SellAnythingForm above.
 */
export function NewListingPicker() {
  const [choice, setChoice] = useState<"none" | "card" | "other">("none");
  const typeButton = (active: boolean) =>
    `rounded-full border px-3 py-1.5 text-sm ${active ? "border-[#d4a574] bg-[#d4a574] font-medium text-[#1c1814]" : "border-white/15 text-[#f3ecdf] hover:border-white/30"}`;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 sm:p-6">
        <span className="text-sm text-[#b3a694]">What are you selling?</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="What are you selling">
          <button type="button" aria-pressed={choice === "card"} onClick={() => setChoice("card")} className={typeButton(choice === "card")}>
            A card
          </button>
          <button type="button" aria-pressed={choice === "other"} onClick={() => setChoice("other")} className={typeButton(choice === "other")}>
            Something else
          </button>
        </div>
        {choice === "card" ? (
          <p className="text-sm leading-relaxed text-[#b3a694]">
            Pick a copy from your collection first — every card listing starts there, so it can never describe a card you don’t hold.
          </p>
        ) : choice === "other" ? (
          <p className="text-sm leading-relaxed text-[#b3a694]">
            A digital download, a license key, a physical item, or a service — same checkout, same storefront as a card.
          </p>
        ) : null}
      </div>
      {choice === "other" ? <SellAnythingForm /> : null}
    </div>
  );
}
