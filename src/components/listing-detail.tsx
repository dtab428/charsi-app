"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Gift, Loader2Icon, MessageCircle, Pencil, Save, Send, ShieldCheck, ShoppingBag, Trash2, Undo2, Upload, X } from "lucide-react";
import { LiveDot, ShieldIcon } from "@/components/charsi-icons";
import { Button } from "@/components/ui/button";
import { CardPicture } from "@/components/card-picture";
import { ConfirmAction } from "@/components/confirm-action";
import { useCurrency } from "@/components/currency";
import { ListingPhotos } from "@/components/listing-photos";
import { Skeleton } from "@/components/ui/skeleton";
import { certLookupUrl } from "@/lib/cert";
import type { ReputationScore } from "@/lib/reputation-pure";
import { SellerReputationChips } from "@/components/seller-reputation-chips";
import { sellerHref } from "@/lib/seller-profile";
import { findPrinting } from "@/lib/printing";
import { finishOf, releaseYear, exactDateTime, relativeTimeLabel } from "@/lib/format";
import { printLabel } from "@/lib/prints";
import { canBid, canCancelAuction, formatTimeLeft, nextMinimumBid, timeLeftMs } from "@/lib/auctions";
import { GRADE_OPTIONS, GRADING_COMPANIES } from "@/lib/listing-filters";
import { dollarsToCents, hasOwnPhoto, isImportedPhoto, MAX_LISTING_PHOTOS, type InquiryRow, type OfferEventRow, type OfferRow, type OfferWithTurn, type PublicListing } from "@/lib/marketplace";
import { displayTitleForListing, fulfillmentForProductType, productTypeLabel } from "@/lib/product-types";
import {
  hasTimestampPhoto,
  TIMESTAMP_ATTEST_LABEL,
  TIMESTAMP_ATTEST_NOTE,
  TIMESTAMP_BADGE_LABEL,
  TIMESTAMP_BADGE_NOTE,
} from "@/lib/timestamp-photo";
import { isListingPhotoFile, LISTING_PHOTO_INPUT_ACCEPT, remainingPhotoSlots, UNCONVERTIBLE_PHOTO_ERROR } from "@/lib/listing-photos";
import { formatPhotoFeedback, preparePhotoFileDetailed } from "@/lib/photo-compress";
import { printingName } from "@/lib/printing";
import { WEARS, WEAR_LABEL, isWear } from "@/lib/wear";
import type { SyncPlan } from "@/lib/reddit-sync";
import type { PriceQuote } from "@/lib/types";
import type { DropView } from "@/lib/drops";

/**
 * The seller's photos of the actual card: thumbnails with remove, plus
 * the upload control. Shared by the draft review and the live-listing
 * section below — the server allows photo changes while a listing is a
 * draft, active, or reserved, so both places use the same control.
 *
 * The file input is `sr-only`, not `hidden`: a display:none input never
 * opens the photo picker on iOS Safari, whether it is triggered by a
 * label tap or by .click() — the create-listing form had the same
 * problem. sr-only keeps it rendered (1px, clipped) so the picker opens.
 */
function SellerPhotos({
  photos,
  sourceName,
  uploading,
  error,
  feedback,
  onUpload,
  onRemove,
}: {
  photos: string[];
  sourceName: string;
  uploading: boolean;
  error: string | null;
  feedback: string | null;
  onUpload: (files: FileList | null) => void;
  onRemove: (url: string) => void;
}) {
  return (
    <>
      <ul className="mb-3 flex flex-wrap gap-2">
        {photos.map((url) => (
          <li key={url} className="relative w-20">
            <img src={url} alt="Listing photo" className="aspect-[120/168] w-full rounded-md bg-[#2a241e] object-cover" />
            <span className="mt-1 block text-center text-[10px] text-[#b3a694]">{isImportedPhoto(url) ? `From ${sourceName}` : "Your photo"}</span>
            <button type="button" onClick={() => onRemove(url)} className="absolute top-1 right-1 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] text-white" aria-label="Remove photo">
              ✕
            </button>
          </li>
        ))}
      </ul>
      {photos.length < MAX_LISTING_PHOTOS ? (
        <label className="mb-3 inline-block cursor-pointer rounded-full border border-white/15 px-3 py-1.5 text-sm text-[#f3ecdf] hover:border-white/30">
          {uploading ? "Uploading…" : "Upload your own photos"}
          <input
            type="file"
            accept={LISTING_PHOTO_INPUT_ACCEPT}
            multiple
            className="sr-only"
            onChange={(event) => {
              onUpload(event.target.files);
              event.target.value = "";
            }}
          />
        </label>
      ) : null}
      {error ? <p className="mb-2 text-sm text-[#e8a0a0]">{error}</p> : null}
      {feedback ? <p className="mb-2 text-xs text-[#f3ecdf]">{feedback}</p> : null}
    </>
  );
}

export type ListingVerification = {
  status: "pending" | "verified" | "expired";
  /** The code, only ever sent to the seller. */
  code: string | null;
  expiresAt: string;
  verifiedAt: string | null;
};

/** One row of the public bid history: the route masks names for non-sellers, and flags the viewer's own bids. */
type BidView = {
  id: string;
  amountCents: number;
  createdAt: string;
  bidderName: string;
  mine: boolean;
};

function BidHistory({ bids, startingBidCents }: { bids: BidView[] | null; startingBidCents: number }) {
  const { dual } = useCurrency();
  return (
    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Bids{bids ? ` (${bids.length})` : ""}</h3>
      {bids === null ? (
        <p className="text-sm text-[#b3a694]">Loading…</p>
      ) : bids.length === 0 ? (
        <p className="text-sm text-[#b3a694]">No bids yet — the starting bid is {dual(startingBidCents / 100, "USD")}.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {bids.map((bid) => (
            <li key={bid.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span>
                <span className="font-serif text-lg text-[#f3ecdf]">{dual(bid.amountCents / 100, "USD")}</span>{" "}
                <span className="text-[#b3a694]">from {bid.mine ? "you" : bid.bidderName}</span>
              </span>
              <span className="text-xs text-[#b3a694]">{new Date(bid.createdAt).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One offer row (Dec 25, 2026 — messaging build): the amount, who
 * sent it (a link to their seller profile), the status, and when it
 * was made — plus the turn actions and the full history.
 *
 * Turn rule: the row shows Accept / Decline / Counter only to the
 * party whose turn it is — the seller when the last step came from
 * the buyer (or there is no step yet: the original offer), the buyer
 * when the last step came from the seller. A decided offer shows no
 * actions. History loads on demand from the offer's event trail, so
 * every counter and decision reads with its timestamp.
 */
function OfferItem({
  offer,
  listingId,
  viewerIsSeller,
  actionsEnabled,
  deciding,
  highlight,
  onDecide,
  onCounter,
}: {
  offer: OfferWithTurn;
  listingId: string;
  viewerIsSeller: boolean;
  actionsEnabled: boolean;
  deciding: { id: string; status: string } | null;
  highlight?: boolean;
  onDecide: (offer: OfferRow, status: "accepted" | "declined") => void;
  onCounter: (offer: OfferRow, amountCents: number, message: string) => Promise<boolean>;
}) {
  const { dual } = useCurrency();
  const [history, setHistory] = useState<OfferEventRow[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [counterOpen, setCounterOpen] = useState(false);
  const [counterAmount, setCounterAmount] = useState("");
  const [counterMessage, setCounterMessage] = useState("");
  const [counterError, setCounterError] = useState<string | null>(null);
  const [counterBusy, setCounterBusy] = useState(false);

  const myTurn =
    offer.status === "open" &&
    (viewerIsSeller ? offer.lastEventRole === "buyer" || offer.lastEventRole === null : offer.lastEventRole === "seller");
  const busy = deciding?.id === offer.id;

  async function loadHistory() {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    if (history) return;
    setHistoryLoading(true);
    try {
      const response = await fetch(`/api/listings/${listingId}/offers/${offer.id}/history`);
      if (response.ok) {
        const payload = (await response.json()) as { events?: OfferEventRow[] };
        setHistory(payload.events ?? []);
      } else {
        setHistory([]);
      }
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function submitCounter() {
    const amountCents = dollarsToCents(counterAmount);
    if (amountCents === null) {
      setCounterError("Enter an amount between $0.50 and $100,000, like 12.50.");
      return;
    }
    if (counterMessage.length > 1000) {
      setCounterError("Keep the note under 1,000 characters.");
      return;
    }
    setCounterBusy(true);
    setCounterError(null);
    try {
      const ok = await onCounter(offer, amountCents, counterMessage);
      if (!ok) return;
      setCounterOpen(false);
      setCounterAmount("");
      setCounterMessage("");
    } finally {
      setCounterBusy(false);
    }
  }

  return (
    <li className={highlight ? "flex flex-col gap-2 rounded-xl border border-[#d4a574] bg-[#d4a574]/10 p-2 text-sm" : "flex flex-col gap-2 text-sm"}>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="font-serif text-lg text-[#f3ecdf]">{dual(offer.amountCents / 100, "USD")}</span>{" "}
          <span className="text-[#b3a694]">
            from{" "}
            <Link href={sellerHref(offer.buyerId)} className="text-[#ecd0ab] hover:underline">
              {offer.buyerName}
            </Link>{" "}
            · {offer.status}
            {offer.lastEventRole === "seller" && offer.status === "open" ? " · seller countered" : null}
          </span>{" "}
          <time dateTime={offer.createdAt} title={exactDateTime(offer.createdAt)} className="text-xs text-[#b3a694]">
            {relativeTimeLabel(offer.createdAt)}
          </time>
          {offer.message ? <span className="block text-xs text-[#b3a694]">“{offer.message}”</span> : null}
        </span>
        <span className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void loadHistory()}>
            {historyOpen ? "Hide history" : "History"}
          </Button>
          {myTurn && actionsEnabled ? (
            <>
              <Button type="button" size="sm" disabled={busy} onClick={() => onDecide(offer, "accepted")}>
                {busy && deciding?.status === "accepted" ? (
                  <>
                    <Loader2Icon className="size-3.5 animate-spin" /> Accepting…
                  </>
                ) : (
                  "Accept"
                )}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onDecide(offer, "declined")}>
                {busy && deciding?.status === "declined" ? (
                  <>
                    <Loader2Icon className="size-3.5 animate-spin" /> Declining…
                  </>
                ) : (
                  "Decline"
                )}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy || counterOpen} onClick={() => setCounterOpen(true)}>
                Counter
              </Button>
            </>
          ) : null}
        </span>
      </span>
      {counterOpen ? (
        <span className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-[#b3a694]">$</span>
            <input
              value={counterAmount}
              onChange={(event) => setCounterAmount(event.target.value)}
              inputMode="decimal"
              placeholder={(offer.amountCents / 100).toFixed(2)}
              disabled={counterBusy}
              className="h-9 w-32 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
            />
          </label>
          <textarea
            value={counterMessage}
            onChange={(event) => setCounterMessage(event.target.value)}
            rows={2}
            maxLength={1000}
            disabled={counterBusy}
            placeholder="A short note with your counter (optional)."
            className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
          />
          {counterError ? <span className="text-sm text-[#e8a0a0]">{counterError}</span> : null}
          <span className="flex gap-2">
            <Button type="button" size="sm" disabled={counterBusy} onClick={() => void submitCounter()}>
              {counterBusy ? "Sending…" : "Send counter"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={counterBusy} onClick={() => setCounterOpen(false)}>
              Cancel
            </Button>
          </span>
        </span>
      ) : null}
      {historyOpen ? (
        historyLoading ? (
          <span className="text-xs text-[#b3a694]">Loading history…</span>
        ) : history && history.length > 0 ? (
          <ol className="flex flex-col gap-1 border-l-2 border-white/10 pl-3">
            {history.map((event) => (
              <li key={event.id} className="text-xs text-[#b3a694]">
                <span className="text-[#f3ecdf]">
                  {event.kind === "offer"
                    ? `${offer.buyerName} offered ${dual(event.amountCents / 100, "USD")}`
                    : event.kind === "counter"
                      ? `${event.actorRole === "seller" ? "Seller" : offer.buyerName} countered at ${dual(event.amountCents / 100, "USD")}`
                      : event.kind === "accepted"
                        ? `Accepted at ${dual(event.amountCents / 100, "USD")}`
                        : event.kind === "declined"
                          ? `Declined at ${dual(event.amountCents / 100, "USD")}`
                          : `Withdrawn at ${dual(event.amountCents / 100, "USD")}`}
                </span>
                {event.message ? <span> — “{event.message}”</span> : null}{" "}
                <time dateTime={event.createdAt} title={exactDateTime(event.createdAt)}>
                  {relativeTimeLabel(event.createdAt)}
                </time>
              </li>
            ))}
          </ol>
        ) : (
          <span className="text-xs text-[#b3a694]">No history yet.</span>
        )
      ) : null}
    </li>
  );
}

export function ListingDetail({
  highlightOfferId = null,
  pendingPurchase = false,
  sellerUnclaimed = false,
  listing,
  viewerId,
  verification,
  paymentMode = "unconfigured",
  sellerBadge = null,
  sellerDiscordUsername = null,
  roleBadges = [],
  canPayNow = false,
  orderUnpaid = false,
  drop = null,
  giveaway = null,
  sellerReputation = null,
  sellerReputationScore = null,
}: {
  /** Slice 17: the offer the seller's DM named — highlight that row on landing. */
  highlightOfferId?: string | null;
  /** Slice 17: a buyer tried to check out — banner for the seller. */
  pendingPurchase?: boolean;
  /** Slice 17: this Discord draft's seller has never signed in — buyers may offer on it, and the bot DMs the seller. */
  sellerUnclaimed?: boolean;
  listing: PublicListing;
  viewerId: string | null;
  verification?: ListingVerification | null;
  /** Stripe mode for this environment: test, live, or unconfigured. Drives the Buy button copy. */
  paymentMode?: "test" | "live" | "unconfigured";
  /** Slice 12: the seller's live Seller badge (label + line), computed on the server so this client component never imports a server-only module. */
  sellerBadge?: { label: string; line: string } | null;
  /** Dec 25: the seller's Discord username (dtab428), shown next to the display name so buyers can find the seller on Discord. Null when unknown — never a raw user id. */
  sellerDiscordUsername?: string | null;
  /**
   * Role badges (§30 Half 3): the seller's Discord server seller
   * roles, one chip per server, each labeled by its source server.
   * A separate badge source from the slice-12 Seller badge above —
   * earned standing from a server, never sold — so the two are never
   * merged into one chip. Computed on the server; [] when none.
   */
  roleBadges?: { label: string; line: string }[];
  /** The viewer is the buyer of an unpaid order on this listing — show Pay now. */
  canPayNow?: boolean;
  /** An unpaid order exists on this listing — the seller's Mark as sold waits for payment. */
  orderUnpaid?: boolean;
  /** Live drop state (slice 13) — null when this listing is not a drop. */
  drop?: DropView | null;
  /** Slice 15: an open giveaway for this listing, if the seller runs one. */
  giveaway?: { id: string; title: string; endsAt: string | null; entryCount: number } | null;
  /** Slice 10: the seller's unified reputation line (spec §19.3), computed by the page. Null when it could not be read. */
  sellerReputation?: string | null;
  /**
   * Slice 10, structured form of sellerReputation: the full score so
   * the seller block can render it as a tight chip row with a band
   * explainer. When present it replaces the plain line above.
   */
  sellerReputationScore?: ReputationScore | null;
}) {
  const router = useRouter();
  const isMine = viewerId === listing.sellerId;
  const card = listing.card;
  // Slice 14 (§16.3): a non-card listing is named by its title, not a
  // card name, and its fulfillment line says plainly how it reaches
  // the buyer. Cards keep the name / set / condition rows.
  const isNonCard = listing.productType !== "card";
  const displayTitle = displayTitleForListing({ productType: listing.productType, title: listing.title, cardName: card?.name ?? null });
  const fulfillment = fulfillmentForProductType(listing.productType);
  const finish = finishOf(listing.printSlug);
  // The catalog fallback matches the listing's print — a holo listing
  // saved on the non-holo number shows the holo twin's scan, never the
  // flat one (Skyridge Umbreon #32 vs H30). The server computes it in
  // toPublicListing; card.large is the safety net for rows built before
  // it existed.
  const catalogImage = listing.catalogImage || card?.large || "";
  const condition =
    listing.kind === "graded" && listing.company && listing.grade
      ? `${listing.company} ${listing.grade}`
      : isWear(listing.wear)
        ? WEAR_LABEL[listing.wear]
        : "Raw";
  const lookup = listing.certNumber && listing.company ? certLookupUrl(listing.company, listing.certNumber) : null;

  const [market, setMarket] = useState<number | null | undefined>(undefined);
  // Dual display (Dan, Dec 25): every price on this page shows USD
  // first with the preferred-currency equivalent in parentheses —
  // checkout always charges in USD, so this annotates, never converts.
  const { dual } = useCurrency();
  const [offers, setOffers] = useState<OfferWithTurn[] | null>(null);
  const [inquiries, setInquiries] = useState<InquiryRow[] | null>(null);
  const [offerAmount, setOfferAmount] = useState("");
  const [offerMessage, setOfferMessage] = useState("");
  const [offerError, setOfferError] = useState<string | null>(null);
  const [offerSent, setOfferSent] = useState(false);
  // Slice 17: the offer went to a seller who hasn't joined Charsi yet — the bot DM'd them.
  const [offerSellerNotified, setOfferSellerNotified] = useState(false);
  const [inquiryMessage, setInquiryMessage] = useState("");
  const [inquiryError, setInquiryError] = useState<string | null>(null);
  const [inquirySent, setInquirySent] = useState<string | null>(null);
  // Dec 25 messaging build: the thread this inquiry opened, so the
  // buyer gets a link straight into the conversation.
  const [myThreadId, setMyThreadId] = useState<string | null>(null);
  // Dec 25 messaging build: which inquiry's Reply button is in flight.
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  // Slice 13: the drop claim — one unit held for an hour, then paid
  // for through the same checkout with the claim id. The server's
  // drop view carries the viewer's live claim when one exists.
  const [myClaim, setMyClaim] = useState<{ id: string; expiresAt: string } | null>(drop?.myClaim ?? null);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimMessage, setClaimMessage] = useState<string | null>(null);
  // Slice 15: a coupon code for this seller's listing (fixed-price
  // only — auctions reject coupons server-side), and the referral
  // remembered from ?ref= on a shared listing link (/r/<sellerId>
  // remembers it in a cookie instead). The referral is stored in the
  // same 30-day cookie the /r/ route sets, so a later sign-in can
  // attribute it at account creation — it never rides to checkout.
  const [couponCode, setCouponCode] = useState("");
  useEffect(() => {
    try {
      const ref = new URLSearchParams(window.location.search).get("ref");
      if (ref) document.cookie = `charsi_ref=${encodeURIComponent(ref)}; Path=/; Max-Age=2592000; SameSite=Lax`;
    } catch {
      // No cookie available — sign-up still works, without attribution.
    }
  }, []);
  const [reprice, setReprice] = useState("");
  const [repriceError, setRepriceError] = useState<string | null>(null);
  // Toast prominence (Dec 25): the actions below had no in-flight state —
  // the button sat still while the save ran, then a toast blended into
  // the page. Each now disables + shows a spinner while its request is
  // in flight, so the user sees the work happening before the toast lands.
  const [savingPrice, setSavingPrice] = useState(false);
  const [savingPhotos, setSavingPhotos] = useState(false);
  const [decidingOffer, setDecidingOffer] = useState<{ id: string; status: "accepted" | "declined" | "countered" } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [pickingCardId, setPickingCardId] = useState<string | null>(null);
  // Unmatched draft (Dec 24): the import couldn't pin the post to a
  // card, so the seller picks one here before publishing.
  const [cardQuery, setCardQuery] = useState("");
  const [cardOptions, setCardOptions] = useState<{ id: string; label: string }[]>([]);
  const [cardSearchBusy, setCardSearchBusy] = useState(false);
  const [cardPickError, setCardPickError] = useState<string | null>(null);
  const [photos, setPhotos] = useState<string[]>(listing.photos ?? []);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoFeedback, setPhotoFeedback] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishBusy, setPublishBusy] = useState(false);
  // Slice 9: the timestamp-photo attestation on publish (Discord drafts
  // only) — the author's checkbox, and which photo is the timestamp
  // photo. Defaults to the first photo; it resets to it whenever the
  // chosen photo leaves the list.
  const [attestTimestamp, setAttestTimestamp] = useState(false);
  const [timestampPhotoChoice, setTimestampPhotoChoice] = useState<string>(listing.photos?.[0] ?? "");
  const timestampPhoto = photos.includes(timestampPhotoChoice) ? timestampPhotoChoice : (photos[0] ?? "");
  const [editKind, setEditKind] = useState<"raw" | "graded">(listing.kind === "graded" ? "graded" : "raw");
  const [editWear, setEditWear] = useState<string>(isWear(listing.wear) ? listing.wear : "NM");
  const [editCompany, setEditCompany] = useState<string>(listing.company ?? "PSA");
  const [editGrade, setEditGrade] = useState<string>(listing.grade ?? "9");
  const [editCert, setEditCert] = useState<string>(listing.certNumber ?? "");
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [markSoldBusy, setMarkSoldBusy] = useState(false);
  const [syncBack, setSyncBack] = useState<SyncPlan | null>(null);
  // Slice 8: the off-platform sale prompt — the seller marked it sold by
  // hand, so the page asks whether the copy leaves their collection.
  const [collectionPrompt, setCollectionPrompt] = useState<{ entryId: string; cardName: string; quantity: number; quantityAtPrompt: number } | null>(null);
  const [collectionPromptBusy, setCollectionPromptBusy] = useState(false);
  const [collectionPromptDone, setCollectionPromptDone] = useState<string | null>(null);
  // Slice 8: cert read off a draft's slab photo (draft review).
  const [scanCertBusy, setScanCertBusy] = useState(false);
  const [scanCertMessage, setScanCertMessage] = useState<string | null>(null);
  const [verify, setVerify] = useState<ListingVerification | null>(verification ?? null);
  // Auctions: bid history, the bid box, and the live countdown.
  const isAuction = listing.listingType === "auction";
  const [bids, setBids] = useState<BidView[] | null>(null);
  const [bidAmount, setBidAmount] = useState("");
  const [bidError, setBidError] = useState<string | null>(null);
  const [bidBusy, setBidBusy] = useState(false);
  const [bidPlaced, setBidPlaced] = useState(false);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [verifyCopied, setVerifyCopied] = useState(false);
  const [banner] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search).get("checkout");
    if (query === "success")
      return "Payment submitted — we're confirming it now. The order will appear in Order history once it's confirmed.";
    if (query === "test-success")
      return "Test checkout completed in test mode. No real money moved — the order appears in Order history once it's confirmed.";
    if (query === "cancelled") return "Checkout was cancelled. The listing is still for sale.";
    return null;
  });

  useEffect(() => {
    let live = true;
    // Slice 14: market prices are a card concept — a download, key,
    // item, or service has no print to price, so no fetch and no row
    // (the render below also hides the row for non-cards).
    if (listing.productType !== "card") return;
    fetch("/api/prices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [listing.cardId] }) })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { quotes?: Record<string, PriceQuote | null> } | null) => {
        if (!live) return;
        const variants = payload?.quotes?.[listing.cardId]?.variants ?? [];
        setMarket(findPrinting(variants, listing.printSlug)?.market ?? null);
      })
      .catch(() => {
        if (live) setMarket(null);
      });
    return () => {
      live = false;
    };
  }, [listing.cardId, listing.printSlug, listing.productType]);

  // Auctions: the countdown ticks every second while the auction is live.
  useEffect(() => {
    if (!isAuction || listing.status !== "active") return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isAuction, listing.status]);

  // Auctions: bid history, newest first. Names arrive masked for
  // non-sellers (the route decides); the viewer's own bids say "you".
  useEffect(() => {
    if (!isAuction) return;
    let live = true;
    fetch(`/api/listings/${listing.id}/bids`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { bids?: BidView[] } | null) => {
        if (live) setBids(payload?.bids ?? []);
      })
      .catch(() => {
        if (live) setBids([]);
      });
    return () => {
      live = false;
    };
  }, [isAuction, listing.id]);

  async function loadSellerData() {
    const [offersResponse, inquiriesResponse] = await Promise.all([
      fetch(`/api/listings/${listing.id}/offers`),
      fetch(`/api/listings/${listing.id}/inquiries`),
    ]);
    if (offersResponse.ok) setOffers(((await offersResponse.json()) as { offers?: OfferWithTurn[] }).offers ?? []);
    if (inquiriesResponse.ok) setInquiries(((await inquiriesResponse.json()) as { inquiries?: InquiryRow[] }).inquiries ?? []);
  }

  async function loadOffers() {
    try {
      const response = await fetch(`/api/listings/${listing.id}/offers`);
      if (response.ok) setOffers(((await response.json()) as { offers?: OfferWithTurn[] }).offers ?? []);
    } catch {
      // The list stays as it was; the offer itself already landed.
    }
  }

  useEffect(() => {
    if (!viewerId) return;
    let live = true;
    // Offers load for the seller (all of them) and for a signed-in
    // buyer (only their own — the route filters). The buyer needs
    // them to answer a counter, not just to send the first offer.
    fetch(`/api/listings/${listing.id}/offers`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { offers?: OfferWithTurn[] } | null) => {
        if (live) setOffers(payload?.offers ?? []);
      })
      .catch(() => {
        if (live) setOffers([]);
      });
    if (!isMine) return;
    fetch(`/api/listings/${listing.id}/inquiries`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { inquiries?: InquiryRow[] } | null) => {
        if (live) setInquiries(payload?.inquiries ?? []);
      })
      .catch(() => {
        if (live) setInquiries([]);
      });
    return () => {
      live = false;
    };
  }, [isMine, viewerId, listing.id]);

  async function submitOffer(event: React.FormEvent) {
    event.preventDefault();
    const amountCents = dollarsToCents(offerAmount);
    if (amountCents === null) {
      setOfferError("Enter an amount between $0.50 and $100,000, like 12.50.");
      return;
    }
    const response = await fetch(`/api/listings/${listing.id}/offers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountCents, message: offerMessage }),
    });
    const payload = (await response.json()) as { error?: string; sellerNotified?: boolean };
    if (!response.ok) {
      setOfferError(payload.error ?? "That didn’t send.");
      return;
    }
    setOfferError(null);
    setOfferSent(true);
    setOfferSellerNotified(payload.sellerNotified === true);
    setOfferAmount("");
    setOfferMessage("");
    // The buyer sees their offer in "Your offers" below, with the
    // counter the seller sends back — reload the list now.
    await loadOffers();
    // Slice 17: when the seller hasn't joined Charsi yet, the offer
    // went to them by Discord DM — say so, so the buyer isn't left
    // wondering whether anyone saw it.
    toast.success(
      payload.sellerNotified === true
        ? "Offer sent — the seller hasn't joined Charsi yet, so we've DM'd them on Discord to claim this listing."
        : "Offer sent.",
    );
  }

  /** Place a bid on an auction: binding, at least the minimum the listing shows. The server re-checks everything — end time included — in one transaction. */
  async function submitBid(event: React.FormEvent) {
    event.preventDefault();
    const amountCents = dollarsToCents(bidAmount);
    if (amountCents === null) {
      setBidError("Enter a bid between $0.50 and $100,000, like 12.50.");
      return;
    }
    setBidBusy(true);
    setBidError(null);
    const response = await fetch(`/api/listings/${listing.id}/bids`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountCents }),
    });
    const payload = (await response.json()) as { error?: string };
    setBidBusy(false);
    if (!response.ok) {
      setBidError(payload.error ?? "That bid didn’t go through.");
      return;
    }
    setBidError(null);
    setBidPlaced(true);
    setBidAmount("");
    toast.success("Bid placed — you’re the highest bidder.");
    router.refresh();
    fetch(`/api/listings/${listing.id}/bids`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { bids?: BidView[] } | null) => setBids(data?.bids ?? []))
      .catch(() => undefined);
  }

  async function submitInquiry(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch(`/api/listings/${listing.id}/inquiries`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: inquiryMessage }),
    });
    const payload = (await response.json()) as { error?: string; note?: string; sellerUsername?: string | null; sellerNotified?: boolean; conversationId?: string | null };
    if (!response.ok) {
      setInquiryError(payload.error ?? "That didn’t send.");
      return;
    }
    setInquiryError(null);
    setInquirySent(payload.note ?? "Message saved.");
    if (payload.conversationId) setMyThreadId(payload.conversationId);
    setInquiryMessage("");
  }

  async function startCheckout() {
    setCheckoutBusy(true);
    setCheckoutError(null);
    const response = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        listingId: listing.id,
        ...(couponCode.trim() ? { couponCode: couponCode.trim() } : {}),
      }),
    });
    const payload = (await response.json()) as { error?: string; url?: string };
    if (!response.ok || !payload.url) {
      setCheckoutError(payload.error ?? "Checkout couldn’t start.");
      setCheckoutBusy(false);
      return;
    }
    window.location.href = payload.url;
  }

  /** Slice 13: claim one unit of this drop — first come first served, one per buyer, held for an hour. */
  async function claimOne() {
    setClaimBusy(true);
    setClaimError(null);
    setClaimMessage(null);
    const response = await fetch(`/api/drops/${listing.id}/claim`, { method: "POST" });
    const payload = (await response.json().catch(() => ({}))) as { error?: string; claim?: { id: string; expiresAt: string }; message?: string };
    setClaimBusy(false);
    if (!response.ok || !payload.claim) {
      setClaimError(payload.error ?? "That claim didn’t go through.");
      return;
    }
    setMyClaim(payload.claim);
    setClaimMessage(payload.message ?? "Claimed — one unit is held for you for an hour.");
    router.refresh();
  }

  /** Slice 13: pay for the claimed unit — the same checkout, with the claim id, for exactly one unit. */
  async function payClaim() {
    const claim = myClaim ?? drop?.myClaim;
    if (!claim) return;
    setCheckoutBusy(true);
    setCheckoutError(null);
    const response = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ listingId: listing.id, dropClaimId: claim.id }),
    });
    const payload = (await response.json()) as { error?: string; url?: string };
    if (!response.ok || !payload.url) {
      setCheckoutError(payload.error ?? "Checkout couldn’t start.");
      setCheckoutBusy(false);
      return;
    }
    window.location.href = payload.url;
  }

  async function decideOffer(offer: OfferRow, status: "accepted" | "declined") {
    setDecidingOffer({ id: offer.id, status });
    try {
      const response = await fetch(`/api/listings/${listing.id}/offers/${offer.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!response.ok) {
        toast.error("That didn’t save.");
        return;
      }
      toast.success(
        status === "accepted"
          ? isMine
            ? "Offer accepted — the listing is reserved for this buyer."
            : "Counter accepted — the listing is reserved for you. You can check out now."
          : "Offer declined.",
      );
      await loadSellerData();
      router.refresh();
    } finally {
      setDecidingOffer(null);
    }
  }

  /** Counter an open offer (Dec 25, 2026 — Dan): a new amount, an optional note, and the other side gets told. The offer row stays open at the new amount; the history keeps every step. Returns false when the counter did not save, so the form stays open. */
  async function counterOfferFn(offer: OfferRow, amountCents: number, message: string): Promise<boolean> {
    setDecidingOffer({ id: offer.id, status: "countered" });
    try {
      const response = await fetch(`/api/listings/${listing.id}/offers/${offer.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "countered", amountCents, message }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        toast.error(payload?.error ?? "That didn’t save.");
        return false;
      }
      toast.success("Counter sent.");
      await loadSellerData();
      router.refresh();
      return true;
    } finally {
      setDecidingOffer(null);
    }
  }

  /** Seller's Reply on an inquiry: open (or find) the thread with that buyer and land in it. */
  async function replyToInquiry(inquiry: InquiryRow) {
    setReplyBusyId(inquiry.id);
    try {
      const response = await fetch(`/api/listings/${listing.id}/thread`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ buyerId: inquiry.buyerId }),
      });
      const payload = (await response.json().catch(() => null)) as { conversation?: { id: string }; error?: string } | null;
      if (!response.ok || !payload?.conversation) {
        toast.error(payload?.error ?? "That didn’t open.");
        return;
      }
      router.push(`/messages/${payload.conversation.id}`);
    } finally {
      setReplyBusyId(null);
    }
  }

  async function savePrice(event: React.FormEvent) {
    event.preventDefault();
    const priceCents = dollarsToCents(reprice);
    if (priceCents === null) {
      setRepriceError("Enter a price between $0.50 and $100,000.");
      return;
    }
    setSavingPrice(true);
    setRepriceError(null);
    try {
      const response = await fetch(`/api/listings/${listing.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ priceCents }),
      });
      if (!response.ok) {
        setRepriceError("That didn’t save.");
        return;
      }
      toast.success("Price updated.");
      router.refresh();
    } finally {
      setSavingPrice(false);
    }
  }

  /** Unmatched draft (Dec 24): search the catalog for the card this post meant, then pick it. Publishing stays blocked until a card is picked. */
  async function searchCards(event: React.FormEvent) {
    event.preventDefault();
    const query = cardQuery.trim();
    if (!query) return;
    setCardSearchBusy(true);
    setCardPickError(null);
    try {
      const response = await fetch("/api/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: query }),
      });
      if (!response.ok) {
        setCardPickError("That search didn’t work.");
        return;
      }
      const body = (await response.json()) as {
        items?: { card?: { id: string; name: string; set?: string; num?: string }; status?: string }[];
      };
      const options = (body.items ?? [])
        .filter((item) => item.card && item.status === "matched")
        .slice(0, 8)
        .map((item) => ({
          id: item.card?.id as string,
          label: `${item.card?.name ?? ""} · ${item.card?.set ?? ""} #${item.card?.num ?? ""}`.trim(),
        }));
      setCardOptions(options);
      if (options.length === 0) setCardPickError("No card matched that — try the set or number too.");
    } catch {
      setCardPickError("That search didn’t work.");
    } finally {
      setCardSearchBusy(false);
    }
  }

  async function pickCard(cardId: string) {
    setCardPickError(null);
    setPickingCardId(cardId);
    try {
      const response = await fetch(`/api/listings/${listing.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cardId }),
      });
      if (!response.ok) {
        setCardPickError("That didn’t save.");
        return;
      }
      toast.success("Card picked — fix the grading below, then publish.");
      router.refresh();
    } finally {
      setPickingCardId(null);
    }
  }

  /** Runs only from the confirm modal: a draft is discarded for real, a live listing is moved back to drafts (Dec 25, 2026 — Dan: cancel never deletes). */
  async function cancelListing() {
    setCancelling(true);
    try {
      const response = await fetch(`/api/listings/${listing.id}`, { method: "DELETE" });
      if (!response.ok) {
        toast.error(listing.status === "draft" ? "That draft didn’t delete." : "That didn’t cancel.");
        return;
      }
      setConfirmCancel(false);
      toast.success(listing.status === "draft" ? "Draft deleted." : "Listing cancelled — moved back to your drafts.");
      router.push("/account/drafts");
    } finally {
      setCancelling(false);
    }
  }

  /** Upload the seller's own photos of the actual card — drafts and live listings alike. Big phone photos (HEIC included) are shrunk on-device to a high-quality WebP that fits the cap first; only what still does not fit is rejected, with the same limits the route enforces. */
  async function uploadSellerPhotos(files: FileList | null) {
    const picked = [...(files ?? [])];
    if (picked.length === 0) return;
    const prepared = await Promise.all(picked.map((file) => preparePhotoFileDetailed(file)));
    const valid = prepared.filter(({ file }) => isListingPhotoFile(file));
    if (valid.length === 0) {
      setPhotoError(prepared.some(({ detail }) => detail.outcome === "unconvertible") ? UNCONVERTIBLE_PHOTO_ERROR : "Each photo must be a JPEG, PNG, or WebP under 700 KB.");
      return;
    }
    if (valid.length < picked.length) {
      setPhotoError("Some photos were skipped — each must be a JPEG, PNG, or WebP under 700 KB.");
    } else {
      setPhotoError(null);
    }
    const notes = valid.map(({ detail }) => formatPhotoFeedback(detail)).filter((note): note is string => note !== null);
    if (notes.length > 0) setPhotoFeedback(notes.join(" · "));
    const chosen = valid.map(({ file }) => file).slice(0, remainingPhotoSlots(photos.length));
    if (chosen.length === 0) return;
    setPhotoUploading(true);
    const form = new FormData();
    for (const file of chosen) form.append("photos", file);
    const response = await fetch("/api/listings/photos", { method: "POST", body: form });
    const payload = (await response.json().catch(() => ({}))) as { urls?: string[]; error?: string };
    setPhotoUploading(false);
    if (!response.ok || !payload.urls) {
      setPhotoError(payload.error ?? "Those photos didn’t upload.");
      return;
    }
    setPhotos((current) => [...current, ...(payload.urls ?? [])].filter((url, index, all) => all.indexOf(url) === index).slice(0, MAX_LISTING_PHOTOS));
  }

  async function savePhotos() {
    if (photos.length === 0) {
      setPhotoError("Keep at least one photo on the listing.");
      return false;
    }
    setSavingPhotos(true);
    try {
      const response = await fetch(`/api/listings/${listing.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ photos }),
      });
      if (!response.ok) {
        setPhotoError("Those photos didn’t save.");
        return false;
      }
      toast.success("Photos saved.");
      router.refresh();
      return true;
    } finally {
      setSavingPhotos(false);
    }
  }

  /** Draft review: fix the condition or grading the import read wrong. Draft-only — the server refuses these edits once published. */
  async function saveDetails() {
    setEditBusy(true);
    setEditError(null);
    const body: Record<string, unknown> =
      editKind === "raw"
        ? { kind: "raw", wear: editWear }
        : { kind: "graded", company: editCompany, grade: editGrade, certNumber: editCert.trim() || null };
    const response = await fetch(`/api/listings/${listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    setEditBusy(false);
    if (!response.ok) {
      setEditError("That didn’t save — check the company, grade, and cert number.");
      return;
    }
    toast.success("Details updated.");
    router.refresh();
  }

  /**
   * Publish a draft: saves any photo changes first, then flips it active.
   * Other drafts need at least one seller-owned photo. A Discord draft
   * (slice 9, spec §15.3) needs at least one attached photo — the post's
   * own attachments count, because the attachment IS the timestamp photo —
   * plus the author's attestation checkbox and a timestamp photo picked
   * from the list. The server enforces both; these checks just fail fast
   * with the same plain messages.
   */
  async function publishDraft() {
    setPublishBusy(true);
    setPublishError(null);
    if (listing.source === "discord") {
      if (photos.length === 0) {
        setPublishError("Add at least one photo of the card before publishing — a Discord draft can't be published without a photo.");
        setPublishBusy(false);
        return;
      }
      if (!attestTimestamp) {
        setPublishError("Confirm the timestamp photo before publishing — tick the box saying the photo is a timestamp photo of this card.");
        setPublishBusy(false);
        return;
      }
      if (!timestampPhoto || !photos.includes(timestampPhoto)) {
        setPublishError("Pick one of the listing's photos as the timestamp photo.");
        setPublishBusy(false);
        return;
      }
    } else if (!hasOwnPhoto(photos)) {
      setPublishError(`Add at least one photo of your own — the ${sourceName} photos alone don’t count as your photos of the card.`);
      setPublishBusy(false);
      return;
    }
    const saved = await savePhotos();
    if (!saved) {
      setPublishBusy(false);
      return;
    }
    const response = await fetch(`/api/listings/${listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        listing.source === "discord"
          ? { status: "active", attestTimestamp: true, timestampPhotoUrl: timestampPhoto }
          : { status: "active" },
      ),
    });
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    setPublishBusy(false);
    if (!response.ok) {
      setPublishError(payload.error ?? "That didn’t publish.");
      return;
    }
    toast.success("Listing published.");
    router.refresh();
  }

  /** Ownership verification for an eBay import: get the code, or check it against the live eBay description. A badge, not a publish gate. */
  async function verifyOwnership(check: boolean) {
    setVerifyBusy(true);
    setVerifyMessage(null);
    setVerifyCopied(false);
    const response = await fetch("/api/imports/ebay/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(check ? { listingId: listing.id, check: true } : { listingId: listing.id }),
    });
    const payload = (await response.json().catch(() => null)) as { verification?: ListingVerification; matched?: boolean; message?: string; error?: string } | null;
    setVerifyBusy(false);
    if (!response.ok || !payload?.verification) {
      setVerifyMessage(payload?.error ?? "That didn’t work.");
      return;
    }
    setVerify(payload.verification);
    if (check) {
      setVerifyMessage(
        payload.matched ? "Verified — the code was found in your eBay listing description." : (payload.message ?? "The code wasn’t in the eBay listing description yet."),
      );
      if (payload.matched) router.refresh();
    }
  }

  async function copyVerifyCode() {
    if (!verify?.code) return;
    try {
      await navigator.clipboard.writeText(verify.code);
      setVerifyCopied(true);
    } catch {
      setVerifyMessage("Copy didn’t work — select the code and copy it by hand.");
    }
  }

  /** Mark an imported listing sold — the server answers with the Reddit sync-back plan (dry run in the prototype). */
  async function markSold() {
    setMarkSoldBusy(true);
    const response = await fetch(`/api/listings/${listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "sold" }),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      syncBack?: SyncPlan;
      collectionPrompt?: { entryId: string; cardName: string; quantity: number; quantityAtPrompt: number };
    };
    setMarkSoldBusy(false);
    if (!response.ok) {
      toast.error(payload.error ?? "That didn’t save.");
      return;
    }
    if (payload.syncBack) setSyncBack(payload.syncBack);
    // Slice 8: the seller sold it elsewhere — ask whether the copy
    // leaves their collection. The bot DMs the same question; this is
    // the site half, and answering in either place is enough.
    if (payload.collectionPrompt) setCollectionPrompt(payload.collectionPrompt);
    toast.success("Marked sold.");
    router.refresh();
  }

  /** Answer the collection prompt: yes removes the sold copy from the collection, no keeps it. Either answer dismisses the prompt. */
  async function answerCollectionPrompt(remove: boolean) {
    if (!collectionPrompt) return;
    if (!remove) {
      setCollectionPrompt(null);
      return;
    }
    setCollectionPromptBusy(true);
    const response = await fetch(`/api/listings/${listing.id}/collection-removal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entryId: collectionPrompt.entryId, quantityAtPrompt: collectionPrompt.quantityAtPrompt }),
    });
    const payload = (await response.json().catch(() => ({}))) as { error?: string; alreadyRemoved?: boolean; removed?: boolean; remaining?: number };
    setCollectionPromptBusy(false);
    setCollectionPrompt(null);
    if (!response.ok) {
      toast.error(payload.error ?? "That didn’t save.");
      return;
    }
    setCollectionPromptDone(
      payload.alreadyRemoved
        ? "Already taken out of your collection."
        : payload.removed
          ? "Done — it’s out of your collection."
          : `Done — ${payload.remaining} left in your collection.`,
    );
  }

  /** Read the cert number off a draft's slab photo (slice 8): the author confirms instead of typing. Never blocks the draft. */
  async function scanCert() {
    setScanCertBusy(true);
    setScanCertMessage(null);
    const response = await fetch(`/api/listings/${listing.id}/scan-cert`, { method: "POST" });
    const payload = (await response.json().catch(() => ({}))) as { certNumber?: string | null; company?: string | null; cardName?: string | null; note?: string; error?: string };
    setScanCertBusy(false);
    if (!response.ok) {
      setScanCertMessage(payload.error ?? "That photo didn’t read.");
      return;
    }
    if (!payload.certNumber) {
      setScanCertMessage(payload.note ?? "No cert number read off the photos.");
      return;
    }
    setEditCert(payload.certNumber);
    if (payload.company) setEditCompany(payload.company);
    setEditKind("graded");
    setScanCertMessage(
      payload.cardName ? `Read ${payload.company ?? ""} ${payload.certNumber} — that’s ${payload.cardName} in your collection. Check it, then save.` : `Read ${payload.company ?? ""} ${payload.certNumber} — check it, then save.`,
    );
  }

  /** "Winner didn't pay": release a reserved auction back to ended, so the card is free to list again. The winner is not auto-charged and gets no second-chance offer in v1. */
  async function releaseWinner() {
    setReleaseBusy(true);
    const response = await fetch(`/api/listings/${listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "ended" }),
    });
    setReleaseBusy(false);
    if (!response.ok) {
      toast.error("That didn’t save.");
      return;
    }
    toast.success("Released — the listing is ended and the card is free to list again.");
    router.refresh();
  }

  const forSale = listing.status === "active";
  const isDraft = listing.status === "draft";
  // The cancel modal names live offers (Dec 25, 2026): open offers are
  // declined and an accepted one is cancelled when the listing leaves
  // the market. Offers are still loading when null — the server voids
  // and notifies either way, so the lines just stay hidden until then.
  const openOfferCount = offers?.filter((offer) => offer.status === "open").length ?? 0;
  const acceptedOffer = offers?.find((offer) => offer.status === "accepted") ?? null;
  const cancelLabel = `${listing.card?.name ?? listing.cardId} · ${listing.printLabel}`;
  // Slice 13: a drop sells one unit per claim, never through the
  // normal Buy-everything path or an offer.
  const isDrop = drop !== null;
  const activeClaim = myClaim ?? drop?.myClaim ?? null;
  // Slice 17: buyers can offer on an unclaimed Discord draft — the
  // loop's trigger. The listing stays a draft until the seller claims
  // and publishes it; the offer form is the only buyer action that
  // opens on a draft (no Buy, no checkout, no messages).
  const canOffer = forSale || (isDraft && sellerUnclaimed && !isMine);
  const isImported = listing.source === "reddit" || listing.source === "ebay";
  const sourceName = listing.source === "ebay" ? "eBay" : listing.source === "discord" ? "Discord" : "Reddit";
  // Slice 9: the timestamp-photo badge — a published listing whose draft
  // had an attested photo. "Photo included", never "verified": the photo
  // shows the seller had the card when it was taken, nothing more.
  const showTimestampBadge = listing.status !== "draft" && hasTimestampPhoto(listing);
  // Auction display values: the current bid (or the starting bid before
  // the first bid), the minimum next bid, and the live countdown.
  // Auctions always carry a starting bid, so the ?? 0 only covers an
  // impossible state; a priceless fixed listing keeps displayBidCents
  // null and renders "Best Offer" below.
  const currentBidCents = listing.currentBidCents;
  const startingBidCents = listing.startingBidCents ?? listing.priceCents ?? 0;
  const displayBidCents = isAuction ? (currentBidCents ?? startingBidCents) : listing.priceCents;
  const minimumCents = isAuction ? nextMinimumBid(currentBidCents, startingBidCents) : 0;
  const bidCheck = isAuction ? canBid(listing, viewerId, new Date(nowMs)) : { ok: false as const, reason: "not-auction" as const };
  const canCancel = isAuction ? canCancelAuction(listing, viewerId) : false;
  const timeLeft = isAuction ? formatTimeLeft(timeLeftMs(listing.endsAt, new Date(nowMs))) : "";
  const isWinner = isAuction && listing.status === "reserved" && listing.currentBidderId !== null && listing.currentBidderId === viewerId;
  const auctionStatusNote =
    !isAuction || listing.status === "active"
      ? null
      : listing.status === "reserved"
        ? isWinner
          ? `You won this auction for ${dual((currentBidCents ?? 0) / 100, "USD")} — pay now below, or arrange payment with the seller directly.`
          : `${listing.currentBidderName ?? "The winning bidder"} won this auction for ${dual((currentBidCents ?? 0) / 100, "USD")}. ${isMine ? "Mark it sold once they've paid, or release it if they don't follow through." : "The sale is being arranged."}`
        : listing.status === "ended"
          ? "This auction ended with no bids."
          : listing.status === "sold"
            ? `This auction ended — sold for ${dual((currentBidCents ?? 0) / 100, "USD")}.`
            : `This listing is ${listing.status}.`;

  return (
    <div className="flex flex-col gap-5">
      {banner ? <p className="rounded-2xl border border-[#f0d7a4]/50 bg-[#2a2216] p-4 text-sm leading-relaxed text-[#f3ecdf]">{banner}</p> : null}
      {pendingPurchase && isMine ? (
        <p className="rounded-2xl border border-[#f0d7a4]/50 bg-[#2a2216] p-4 text-sm leading-relaxed text-[#f3ecdf]">
          A buyer tried to buy this card
          {isDraft
            ? " — publish this draft and finish payout setup from your account page so they can pay."
            : " — finish payout setup from your account page so they can pay."}
        </p>
      ) : null}
      {listing.status !== "active" ? (
        <p className="rounded-2xl border border-dashed border-white/15 p-4 text-sm text-[#b3a694]">
          {isDraft
            ? !isMine && sellerUnclaimed && listing.source === "discord"
              ? "This card was posted for sale on Discord — the seller hasn't joined Charsi yet. Make an offer below and the Charsi bot will DM them on Discord to claim it. Nothing is listed until they publish it."
              : listing.source === "discord"
                ? "This is a draft — only you can see it. Check the card, price, and photos below, pick the timestamp photo, then publish it."
                : "This is a draft — only you can see it. Check the card, price, and photos below, add your own photos of the card, then publish it."
            : isAuction && auctionStatusNote
              ? auctionStatusNote
              : `This listing is ${listing.status}. ${listing.status === "reserved" ? "A buyer’s offer was accepted and the sale is being arranged." : ""}`}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
        <aside className="flex flex-col gap-4">
          {listing.photos && listing.photos.length > 0 ? (
            <ListingPhotos
              photos={listing.photos}
              alt={displayTitle}
              fallback={
                card ? <CardPicture src={catalogImage} alt={card.name} finish={finish} badge width={480} height={670} priority className="rounded-xl bg-[#2a241e]" /> : <div className="aspect-[480/670] rounded-xl bg-white/10" />
              }
            />
          ) : card ? (
            <CardPicture src={catalogImage} alt={card.name} finish={finish} badge width={480} height={670} priority className="rounded-xl bg-[#2a241e]" />
          ) : (
            <div className="aspect-[480/670] rounded-xl bg-white/10" />
          )}
          {card ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 text-sm">
              {[
                ["Set", card.setName],
                ["Number", card.printedTotal ? `${card.number}/${card.printedTotal}` : card.number],
                ["Printing", listing.printLabel || printingName(listing.printSlug)],
                ["Condition", condition],
                ["Rarity", card.rarity || "—"],
              ].map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-[#b3a694]">{label}</dt>
                  <dd className="text-right text-[#f3ecdf]">{value}</dd>
                </div>
              ))}
              {lookup ? (
                <div className="contents">
                  <dt className="text-[#b3a694]">Cert #</dt>
                  <dd className="text-right text-[#f3ecdf]">
                    {listing.certNumber}{" "}
                    <a href={lookup} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                      Verify on {listing.company}
                    </a>
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </aside>

        <div className="flex min-w-0 flex-col gap-5">
          <div>
            <h1 className="font-serif text-3xl leading-none tracking-tight sm:text-5xl">{displayTitle}</h1>
            <p className="mt-2 text-sm text-[#b3a694]">
              {isNonCard ? (
                fulfillment.buyerLine
              ) : (
                <>
                  {[card?.setName, card ? releaseYear(card.releaseDate) : "", listing.printLabel].filter(Boolean).join(" · ")}
                  {card ? (
                    <>
                      {" · "}
                      <Link href={`/card/${card.id}/${listing.printSlug}`} className="text-[#ecd0ab] hover:underline">
                        Card page
                      </Link>
                    </>
                  ) : null}
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-baseline gap-4">
            <p className="font-serif text-4xl text-[#f3ecdf]">{displayBidCents == null ? "Best Offer" : dual(displayBidCents / 100, "USD")}</p>
            {!isAuction && displayBidCents === null ? <p className="text-sm text-[#b3a694]">Awaiting price — ask the seller</p> : null}
            {isAuction ? (
              <p className="text-sm text-[#b3a694]">
                {listing.status === "active" ? (
                  <>
                    <span className="mr-2 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]">Auction</span>
                    {currentBidCents !== null ? `Current bid · ends in ${timeLeft}` : `Starting bid · ends in ${timeLeft}`}
                  </>
                ) : listing.status === "reserved" ? (
                  "Winning bid"
                ) : listing.status === "ended" ? (
                  "Auction ended"
                ) : (
                  "Auction"
                )}
              </p>
            ) : null}
            {isNonCard ? null : market !== undefined ? (
              <p className="text-sm text-[#b3a694]">{market != null ? `Market ${dual(market, "USD")} for this printing` : "No market price for this printing yet."}</p>
            ) : (
              <Skeleton className="h-4 w-56 bg-white/10" aria-label="Loading market price" />
            )}
            {listing.compsSnapshot ? (
              <p className="text-sm text-[#b3a694]">
                Recent sales ({listing.compsSnapshot.gradeScope === "raw" ? "raw" : listing.compsSnapshot.gradeScope.replace("-", " ")}): median{" "}
                {dual(listing.compsSnapshot.medianCents / 100, "USD")} across {listing.compsSnapshot.saleCount} sale{listing.compsSnapshot.saleCount === 1 ? "" : "s"} —{" "}
                {dual(listing.compsSnapshot.lowCents / 100, "USD")}–{dual(listing.compsSnapshot.highCents / 100, "USD")}.
              </p>
            ) : null}
          </div>
          {listing.notes ? <p className="text-sm leading-relaxed text-[#f3ecdf]">{listing.notes}</p> : null}
          {listing.lotItems && listing.lotItems.length > 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
              <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Lot contents — {listing.lotItems.length} cards, sold together</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {listing.lotItems.map((item) => (
                  <li key={item.cardId} className="text-[#f3ecdf]">
                    {item.name} · {item.setName} #{item.number} · {printLabel(item.printSlug)}
                    {item.kind === "graded" && item.company && item.grade ? ` · ${item.company} ${item.grade}` : ""}
                    {item.quantity > 1 ? ` ×${item.quantity}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-sm text-[#b3a694]">
            Sold by{" "}
            <Link href={sellerHref(listing.sellerId)} className="text-[#ecd0ab] hover:underline">
              {listing.sellerName}
            </Link>
            {sellerDiscordUsername ? <span className="text-[#b3a694]"> (@{sellerDiscordUsername})</span> : null}
            {listing.productType === "card" || listing.productType === "physical_item"
              ? listing.quantity > 1
                ? ` · ${listing.quantity} copies`
                : " · 1 copy"
              : ""}
            {isNonCard ? (
              <span className="ml-2 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]">{productTypeLabel(listing.productType)}</span>
            ) : null}
            {isDrop && drop ? (
              <span className="ml-2 inline-flex items-center gap-1.5 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]">
                {drop.status === "live" ? (
                  <>
                    <LiveDot /> LIVE DROP
                  </>
                ) : drop.status === "sold-out" ? (
                  "Drop · sold out"
                ) : (
                  "Drop"
                )}
              </span>
            ) : null}
            {verify?.status === "verified" ? (
              <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-[#9dc89a]/40 bg-[#22301f] px-2 py-0.5 text-xs text-[#bfe3b8]">
                <ShieldIcon className="size-3.5 shrink-0" /> Verified owner
              </span>
            ) : null}
            {showTimestampBadge ? (
              <span className="ml-2 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]">{TIMESTAMP_BADGE_LABEL}</span>
            ) : null}
            {sellerBadge ? (
              <span className="ml-2 rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2 py-0.5 text-xs font-medium text-[#ecd0ab]" title={sellerBadge.line}>
                {sellerBadge.label}
              </span>
            ) : null}
            {roleBadges.map((roleBadge) => (
              <span key={roleBadge.label} className="ml-2 rounded-full border border-[#8fb8d8]/50 bg-[#8fb8d8]/10 px-2 py-0.5 text-xs font-medium text-[#c4dcf0]" title={roleBadge.line}>
                {roleBadge.label}
              </span>
            ))}
          </p>
          {showTimestampBadge ? <p className="text-sm leading-relaxed text-[#b3a694]">{TIMESTAMP_BADGE_NOTE}</p> : null}
          {sellerReputationScore ? (
            <SellerReputationChips score={sellerReputationScore} />
          ) : sellerReputation ? (
            <p className="text-sm text-[#b3a694]">{sellerReputation}</p>
          ) : null}

          {!viewerId ? (
            <div className="rounded-2xl border border-dashed border-white/15 p-4 text-sm text-[#b3a694]">
              {isAuction
                ? "Sign in with Discord to place a bid or contact the seller."
                : "Sign in with Discord to make an offer, contact the seller, or check out."}
            </div>
          ) : isMine ? (
            <section className="flex flex-col gap-5">
              {isDrop && drop ? (
                <div className="rounded-2xl border border-[#d4a574]/50 bg-[#2a2216] p-4">
                  <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your drop</h3>
                  {drop.status === "scheduled" && isDraft ? (
                    <p className="text-sm leading-relaxed text-[#f3ecdf]">
                      Drop scheduled for {new Date(drop.startsAt).toLocaleString()} — publish this listing with photos before then or it won’t go live.
                    </p>
                  ) : drop.status === "scheduled" ? (
                    <p className="text-sm leading-relaxed text-[#f3ecdf]">
                      Goes live {new Date(drop.startsAt).toLocaleString()} · {drop.stock} units at {dual((listing.priceCents ?? 0) / 100, "USD")} each.
                    </p>
                  ) : drop.status === "live" ? (
                    <p className="text-sm leading-relaxed text-[#f3ecdf]">
                      Live now · {drop.unitsLeft} of {drop.stock} left · {drop.activeClaims} claimed and unpaid. Sold out closes automatically.
                    </p>
                  ) : (
                    <p className="text-sm leading-relaxed text-[#f3ecdf]">Sold out — all {drop.stock} units claimed.</p>
                  )}
                </div>
              ) : null}
              {isDraft ? (
                <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                  <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Review this draft</h3>
                  {isImported && listing.originRef ? (
                    <p className="mb-3 text-sm text-[#b3a694]">
                      Imported from{" "}
                      <a href={listing.originRef} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                        {listing.source === "ebay" ? "the eBay listing" : "the Reddit post"}
                      </a>{" "}
                      — it stays a draft until you publish it. Nothing is listed, and {listing.source === "ebay" ? "nothing was changed on eBay." : "nothing was posted back to Reddit."}
                    </p>
                  ) : null}
                  {listing.source === "discord" && listing.originRef ? (
                    <p className="mb-3 text-sm text-[#b3a694]">
                      Imported from{" "}
                      <a href={listing.originRef} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                        your Discord post
                      </a>{" "}
                      — it stays a draft until you publish it. Nothing is listed, and nothing was posted back to Discord.
                    </p>
                  ) : null}
                  <div className="mb-3 rounded-xl border border-white/10 bg-[#14110e] p-3">
                    <h4 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Condition and grading</h4>
                    {isDraft && listing.cardId === null ? (
                      <div className="mb-3 rounded-xl border border-[#d4a574]/40 bg-[#d4a574]/10 p-3">
                        <h4 className="mb-1 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Pick the card</h4>
                        <p className="mb-2 text-xs leading-relaxed text-[#b3a694]">
                          This draft came from a post the import couldn&apos;t pin to a card. Search and pick it — publishing stays blocked until you do.
                        </p>
                        <form onSubmit={searchCards} className="flex flex-wrap items-center gap-2">
                          <input
                            value={cardQuery}
                            onChange={(event) => setCardQuery(event.target.value)}
                            placeholder="Card name, set, number…"
                            className="h-9 min-w-0 flex-1 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
                          />
                          <Button type="submit" size="sm" disabled={cardSearchBusy}>
                            {cardSearchBusy ? "Searching…" : "Search"}
                          </Button>
                        </form>
                        {cardOptions.length > 0 ? (
                          <ul className="mt-2 flex flex-col gap-1">
                            {cardOptions.map((option) => (
                              <li key={option.id}>
                                <button
                                  type="button"
                                  disabled={pickingCardId === option.id}
                                  onClick={() => void pickCard(option.id)}
                                  className="w-full rounded-lg border border-white/10 px-3 py-1.5 text-left text-sm text-[#f3ecdf] hover:border-[#d4a574] disabled:opacity-50"
                                >
                                  {pickingCardId === option.id ? "Picking…" : option.label}
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {cardPickError ? <p className="mt-2 text-sm text-[#e8a0a0]">{cardPickError}</p> : null}
                      </div>
                    ) : null}
                    <p className="mb-2 text-xs leading-relaxed text-[#b3a694]">Fix anything the import read wrong — the title doesn’t always say it right.</p>
                    <div className="mb-2 flex gap-2" role="group" aria-label="Kind">
                      {(["raw", "graded"] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          aria-pressed={editKind === kind}
                          onClick={() => setEditKind(kind)}
                          className={`rounded-full border px-3 py-1 text-xs ${editKind === kind ? "border-[#d4a574] bg-[#d4a574] font-medium text-[#1c1814]" : "border-white/15 text-[#f3ecdf] hover:border-white/30"}`}
                        >
                          {kind === "raw" ? "Raw" : "Graded"}
                        </button>
                      ))}
                    </div>
                    {editKind === "raw" ? (
                      <label className="flex items-center gap-2 text-sm text-[#b3a694]">
                        Wear
                        <select value={editWear} onChange={(event) => setEditWear(event.target.value)} className="h-9 rounded-xl border border-white/15 bg-[#14110e] px-2 text-sm text-[#f3ecdf] outline-none focus:border-[#f0d7a4]">
                          {WEARS.map((wear) => (
                            <option key={wear} value={wear}>
                              {WEAR_LABEL[wear]}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <label className="flex items-center gap-2 text-[#b3a694]">
                          Company
                          <select value={editCompany} onChange={(event) => setEditCompany(event.target.value)} className="h-9 rounded-xl border border-white/15 bg-[#14110e] px-2 text-[#f3ecdf] outline-none focus:border-[#f0d7a4]">
                            {GRADING_COMPANIES.map((company) => (
                              <option key={company} value={company}>
                                {company}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex items-center gap-2 text-[#b3a694]">
                          Grade
                          <select value={editGrade} onChange={(event) => setEditGrade(event.target.value)} className="h-9 rounded-xl border border-white/15 bg-[#14110e] px-2 text-[#f3ecdf] outline-none focus:border-[#f0d7a4]">
                            {GRADE_OPTIONS.map((grade) => (
                              <option key={grade} value={grade}>
                                {grade}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex items-center gap-2 text-[#b3a694]">
                          Cert #
                          <input
                            value={editCert}
                            onChange={(event) => setEditCert(event.target.value)}
                            placeholder={editCompany === "TAG" ? "P1234567" : "12345678"}
                            className="h-9 w-32 rounded-xl border border-white/15 bg-[#14110e] px-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
                          />
                        </label>
                        {listing.photos.length > 0 ? (
                          <Button type="button" size="sm" variant="outline" disabled={scanCertBusy} onClick={() => void scanCert()}>
                            {scanCertBusy ? "Reading…" : "Read cert from photo"}
                          </Button>
                        ) : null}
                      </div>
                    )}
                    {scanCertMessage ? <p className="mt-2 text-sm text-[#f3ecdf]">{scanCertMessage}</p> : null}
                    <div className="mt-2">
                      <Button type="button" size="sm" variant="outline" disabled={editBusy} onClick={() => void saveDetails()}>
                        {editBusy ? "Saving…" : "Save details"}
                      </Button>
                    </div>
                    {editError ? <p className="mt-2 text-sm text-[#e8a0a0]">{editError}</p> : null}
                  </div>
                  <SellerPhotos
                    photos={photos}
                    sourceName={sourceName}
                    uploading={photoUploading}
                    error={photoError}
                    feedback={photoFeedback}
                    onUpload={(files) => void uploadSellerPhotos(files)}
                    onRemove={(url) => setPhotos((current) => current.filter((photo) => photo !== url))}
                  />
                  {listing.source === "discord" ? (
                    <>
                      <p className="mb-3 text-xs leading-relaxed text-[#b3a694]">
                        Publishing needs at least one photo — the photos from your Discord post count, including the timestamp photo. Pick which photo is the
                        timestamp photo, then confirm it below.
                      </p>
                      <label className="mb-3 flex items-center gap-2 text-sm text-[#b3a694]">
                        Timestamp photo
                        <select
                          value={timestampPhoto}
                          onChange={(event) => setTimestampPhotoChoice(event.target.value)}
                          className="h-9 rounded-xl border border-white/15 bg-[#14110e] px-2 text-sm text-[#f3ecdf] outline-none focus:border-[#f0d7a4]"
                        >
                          {photos.map((url, index) => (
                            <option key={url} value={url}>
                              Photo {index + 1}
                              {isImportedPhoto(url) ? " (from Discord)" : " (your photo)"}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="mb-2 flex cursor-pointer items-start gap-2 text-sm text-[#f3ecdf]">
                        <input type="checkbox" checked={attestTimestamp} onChange={(event) => setAttestTimestamp(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#d4a574]" />
                        <span>{TIMESTAMP_ATTEST_LABEL}</span>
                      </label>
                      <p className="mb-3 text-xs leading-relaxed text-[#b3a694]">{TIMESTAMP_ATTEST_NOTE}</p>
                    </>
                  ) : (
                    <p className="mb-3 text-xs leading-relaxed text-[#b3a694]">
                      Publishing needs at least one photo that isn’t from {sourceName} — your own photo of the card, or a slab photo. The {sourceName} photos
                      stay on the listing unless you remove them.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={savingPhotos} onClick={() => void savePhotos()}>
                      {savingPhotos ? (
                        <>
                          <Loader2Icon className="size-3.5 animate-spin" /> Saving…
                        </>
                      ) : (
                        <>
                          <Save className="size-4 shrink-0" aria-hidden /> Save photos
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="gap-1.5"
                      disabled={publishBusy || (listing.source === "discord" ? photos.length === 0 || !attestTimestamp : !hasOwnPhoto(photos))}
                      onClick={() => void publishDraft()}
                    >
                      <Upload className="size-4 shrink-0" aria-hidden />
                      {publishBusy ? "Publishing…" : "Publish listing"}
                    </Button>
                    <Button type="button" size="sm" variant="destructive" className="gap-1.5" disabled={cancelling} onClick={() => setConfirmCancel(true)}>
                      {cancelling ? (
                        <>
                          <Loader2Icon className="size-3.5 animate-spin" /> Cancelling…
                        </>
                      ) : (
                        <>
                          <X className="size-4 shrink-0" aria-hidden /> Discard draft
                        </>
                      )}
                    </Button>
                  </div>
                  {publishError ? <p className="mt-2 text-sm text-[#e8a0a0]">{publishError}</p> : null}
                </div>
              ) : null}
              {listing.source === "ebay" ? (
                <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                  <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Verify you own this listing</h3>
                  {verify?.status === "verified" ? (
                    <p className="text-sm text-[#f3ecdf]">
                      ✓ Verified owner — the code was found in the eBay listing description
                      {verify.verifiedAt ? ` on ${new Date(verify.verifiedAt).toLocaleDateString()}` : ""}. Buyers see the badge on the listing.
                    </p>
                  ) : (
                    <>
                      <p className="mb-3 text-sm leading-relaxed text-[#b3a694]">
                        Prove this eBay listing is yours: add the code below to the eBay listing description, save it, then check. It’s a trust badge for
                        buyers — not a requirement to publish.
                      </p>
                      {verify?.code && verify.status === "pending" ? (
                        <>
                          <p className="mb-2 flex flex-wrap items-center gap-2">
                            <code className="rounded-lg border border-white/15 bg-[#14110e] px-3 py-1.5 font-mono text-sm text-[#f3ecdf]">{verify.code}</code>
                            <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => void copyVerifyCode()}>
                              <Copy className="size-4 shrink-0" aria-hidden />
                              {verifyCopied ? "Copied" : "Copy code"}
                            </Button>
                          </p>
                          <p className="mb-3 text-xs leading-relaxed text-[#b3a694]">Code expires {new Date(verify.expiresAt).toLocaleDateString()} — after that, get a fresh one here.</p>
                          <div className="flex flex-wrap gap-2">
                            <Button type="button" size="sm" className="gap-1.5" disabled={verifyBusy} onClick={() => void verifyOwnership(true)}>
                              <ShieldCheck className="size-4 shrink-0" aria-hidden />
                              {verifyBusy ? "Checking…" : "Check now"}
                            </Button>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={verifyBusy} onClick={() => void verifyOwnership(false)}>
                            <ShieldCheck className="size-4 shrink-0" aria-hidden />
                            {verifyBusy ? "Getting code…" : verify?.status === "expired" ? "Get a fresh code" : "Get a verification code"}
                          </Button>
                        </div>
                      )}
                      {verify?.status === "expired" ? <p className="mt-2 text-sm text-[#e8a0a0]">That code expired — get a fresh one and add it to the description.</p> : null}
                      {verifyMessage ? <p className="mt-2 text-sm text-[#f3ecdf]">{verifyMessage}</p> : null}
                    </>
                  )}
                </div>
              ) : null}
              {!isDraft && (forSale || listing.status === "reserved") ? (
                <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                  <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Photos of the actual card</h3>
                  <p className="mb-3 text-xs leading-relaxed text-[#b3a694]">
                    Buyers see your photos first — the catalog picture never stands in for the card itself. Add up to {MAX_LISTING_PHOTOS} photos; slab
                    photos from the cert stay unless you remove them. Keep at least one photo on the listing.
                  </p>
                  <SellerPhotos
                    photos={photos}
                    sourceName={sourceName}
                    uploading={photoUploading}
                    error={photoError}
                    feedback={photoFeedback}
                    onUpload={(files) => void uploadSellerPhotos(files)}
                    onRemove={(url) => setPhotos((current) => current.filter((photo) => photo !== url))}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={savingPhotos} onClick={() => void savePhotos()}>
                      {savingPhotos ? (
                        <>
                          <Loader2Icon className="size-3.5 animate-spin" /> Saving…
                        </>
                      ) : (
                        <>
                          <Save className="size-4 shrink-0" aria-hidden /> Save photos
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              ) : null}
              {syncBack ? (
                <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                  <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Reddit sync-back — dry run</h3>
                  <p className="mb-2 text-sm text-[#b3a694]">Nothing was posted to Reddit. This is what the live sync would do for the source post:</p>
                  <ol className="flex flex-col gap-2 text-sm text-[#f3ecdf]">
                    {syncBack.actions.map((action) => (
                      <li key={action.step}>
                        {action.step}. {action.method} {action.url} — {action.why}
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">{syncBack.notes.join(" ")}</p>
                </div>
              ) : null}
              {collectionPrompt ? (
                <div className="rounded-2xl border border-[#d4a574]/50 bg-[#2a2216] p-4">
                  <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Take it out of your collection?</h3>
                  <p className="mb-3 text-sm leading-relaxed text-[#f3ecdf]">
                    You sold {collectionPrompt.cardName} — take {collectionPrompt.quantity > 1 ? `${collectionPrompt.quantity} copies out of` : "it out of"} your
                    collection?
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" className="gap-1.5" disabled={collectionPromptBusy} onClick={() => void answerCollectionPrompt(true)}>
                      <Trash2 className="size-4 shrink-0" aria-hidden />
                      {collectionPromptBusy ? "Removing…" : "Yes, take it out"}
                    </Button>
                    <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={collectionPromptBusy} onClick={() => void answerCollectionPrompt(false)}>
                      <Check className="size-4 shrink-0" aria-hidden />
                      Keep it
                    </Button>
                  </div>
                </div>
              ) : null}
              {collectionPromptDone ? <p className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 text-sm text-[#f3ecdf]">{collectionPromptDone}</p> : null}
              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your listing</h3>
                {isAuction ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {canCancel ? (
                        <Button type="button" size="sm" variant="destructive" className="gap-1.5" onClick={() => setConfirmCancel(true)}>
                          <X className="size-4 shrink-0" aria-hidden />
                          Cancel auction
                        </Button>
                      ) : null}
                      {listing.status === "reserved" ? (
                        <>
                          <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={markSoldBusy || orderUnpaid} onClick={() => void markSold()}>
                            <Check className="size-4 shrink-0" aria-hidden />
                            {markSoldBusy ? "Marking…" : orderUnpaid ? "Awaiting payment" : "Mark as sold"}
                          </Button>
                          <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={releaseBusy} onClick={() => void releaseWinner()}>
                            <Undo2 className="size-4 shrink-0" aria-hidden />
                            {releaseBusy ? "Releasing…" : "Winner didn't pay"}
                          </Button>
                        </>
                      ) : null}
                    </div>
                    {listing.status === "active" && !canCancel ? (
                      <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">
                        Bids are binding — this auction can’t be cancelled once the first bid lands. It closes on its own when time runs out.
                      </p>
                    ) : null}
                    {listing.status === "reserved" ? (
                      <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">
                        {listing.currentBidderName} won at {dual((currentBidCents ?? 0) / 100, "USD")} — mark it sold once they’ve paid, or release it if
                        they don’t follow through.
                        {orderUnpaid ? " Payment hasn’t confirmed yet, so Mark as sold is locked until it does." : ""}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <form onSubmit={savePrice} className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-[#b3a694]">Price $</span>
                    <input
                      value={reprice}
                      onChange={(event) => setReprice(event.target.value)}
                      inputMode="decimal"
                      placeholder={listing.priceCents !== null ? (listing.priceCents / 100).toFixed(2) : "Best Offer"}
                      className="h-9 w-32 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
                    />
                    <Button type="submit" size="sm" className="gap-1.5" disabled={savingPrice}>
                      {savingPrice ? (
                        <>
                          <Loader2Icon className="size-3.5 animate-spin" /> Updating…
                        </>
                      ) : (
                        <>
                          <Pencil className="size-4 shrink-0" aria-hidden /> Update price
                        </>
                      )}
                    </Button>
                    <Button type="button" size="sm" variant="destructive" className="gap-1.5" disabled={cancelling} onClick={() => setConfirmCancel(true)}>
                      {cancelling ? (
                        <>
                          <Loader2Icon className="size-3.5 animate-spin" /> Cancelling…
                        </>
                      ) : (
                        <>
                          <X className="size-4 shrink-0" aria-hidden /> Cancel listing
                        </>
                      )}
                    </Button>
                    {isImported && (forSale || listing.status === "reserved") ? (
                      <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={markSoldBusy || orderUnpaid} onClick={() => void markSold()}>
                        <Check className="size-4 shrink-0" aria-hidden />
                        {markSoldBusy ? "Marking…" : orderUnpaid ? "Awaiting payment" : "Mark as sold"}
                      </Button>
                    ) : null}
                  </form>
                )}
                {!isAuction && repriceError ? <p className="mt-2 text-sm text-[#e8a0a0]">{repriceError}</p> : null}
              </div>

              <ConfirmAction
                open={confirmCancel}
                onOpenChange={setConfirmCancel}
                title={isDraft ? "Delete this draft?" : isAuction ? "Cancel this auction?" : `Cancel ${cancelLabel}?`}
                body={
                  isDraft ? (
                    "It will be permanently deleted and can't be re-published."
                  ) : (
                    <>
                      {isAuction ? "This auction" : "This listing"} will be cancelled and moved back to your drafts. You can re-publish it anytime, or
                      delete it from drafts. It will no longer appear in My Listings.
                      {acceptedOffer ? (
                        <>
                          {" "}
                          An accepted offer for ${(acceptedOffer.amountCents / 100).toFixed(2)} will be cancelled and the buyer will be told.
                        </>
                      ) : openOfferCount > 0 ? (
                        <>
                          {" "}
                          {openOfferCount === 1
                            ? "1 open offer will be declined and the buyer will be told."
                            : `${openOfferCount} open offers will be declined and each buyer will be told.`}
                        </>
                      ) : null}
                    </>
                  )
                }
                confirmLabel={isDraft ? "Delete draft" : "Move to drafts"}
                cancelLabel={isDraft ? "Keep draft" : "Keep listing"}
                onConfirm={() => void cancelListing()}
                busy={cancelling}
              />

              {isAuction && !isDraft ? <BidHistory bids={bids} startingBidCents={startingBidCents} /> : null}

              {/* Slice 17: offers show on the seller's own draft too —
                  that's the pending transaction the DM lands them on.
                  Accept/decline stay gated on forSale below, so the
                  seller publishes the draft first, then decides. */}
              <>
              {!isAuction ? (
              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Offers</h3>
                {isDraft && offers !== null && offers.some((offer) => offer.status === "open") ? (
                  <p className="mb-3 text-sm text-[#b3a694]">Publish this draft first — then you can accept or decline an offer.</p>
                ) : null}
                {offers === null ? (
                  <p className="text-sm text-[#b3a694]">Loading…</p>
                ) : offers.length === 0 ? (
                  <p className="text-sm text-[#b3a694]">No offers yet.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {offers.map((offer) => (
                      <OfferItem
                        key={offer.id}
                        offer={offer}
                        listingId={listing.id}
                        viewerIsSeller
                        actionsEnabled={forSale}
                        deciding={decidingOffer}
                        highlight={offer.id === highlightOfferId}
                        onDecide={(entry, status) => void decideOffer(entry, status)}
                        onCounter={(entry, amountCents, message) => counterOfferFn(entry, amountCents, message)}
                      />
                    ))}
                  </ul>
                )}
              </div>
              ) : null}

              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Messages from buyers</h3>
                {inquiries === null ? (
                  <p className="text-sm text-[#b3a694]">Loading…</p>
                ) : inquiries.length === 0 ? (
                  <p className="text-sm text-[#b3a694]">No messages yet. Buyers reach you on Discord — your name is on the listing.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {inquiries.map((inquiry) => (
                      <li key={inquiry.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>
                          <Link href={sellerHref(inquiry.buyerId)} className="text-[#ecd0ab] hover:underline">
                            {inquiry.buyerName}
                          </Link>
                          <span className="text-[#b3a694]">: </span>
                          <span className="text-[#f3ecdf]">{inquiry.message}</span>{" "}
                          <time dateTime={inquiry.createdAt} title={exactDateTime(inquiry.createdAt)} className="text-xs text-[#b3a694]">
                            {relativeTimeLabel(inquiry.createdAt)}
                          </time>
                        </span>
                        <Button type="button" size="sm" variant="outline" disabled={replyBusyId === inquiry.id} onClick={() => void replyToInquiry(inquiry)}>
                          {replyBusyId === inquiry.id ? (
                            <>
                              <Loader2Icon className="size-3.5 animate-spin" /> Opening…
                            </>
                          ) : (
                            "Reply"
                          )}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              </>
            </section>
          ) : (
            <section className="flex flex-col gap-5">
              {isAuction ? (
                <>
                  <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                    <h3 className="mb-3 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Place a bid</h3>
                    {listing.status === "active" ? (
                      <form onSubmit={submitBid} className="flex flex-col gap-3">
                        <p className="text-sm text-[#b3a694]">
                          Minimum bid {dual(minimumCents / 100, "USD")} — bids are binding, and the highest bid wins when time runs out.
                        </p>
                        <label className="flex items-center gap-2 text-sm">
                          <span className="text-[#b3a694]">$</span>
                          <input
                            value={bidAmount}
                            onChange={(event) => setBidAmount(event.target.value)}
                            inputMode="decimal"
                            placeholder={(minimumCents / 100).toFixed(2)}
                            disabled={!bidCheck.ok || bidBusy}
                            className="h-10 w-36 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
                          />
                        </label>
                        {bidError ? <p className="text-sm text-[#e8a0a0]">{bidError}</p> : null}
                        {bidPlaced ? <p className="text-sm text-[#f3ecdf]">Bid placed — you’re the highest bidder. You’ll get an email if someone outbids you.</p> : null}
                        {!bidCheck.ok ? (
                          <p className="text-sm text-[#e8a0a0]">{bidCheck.reason === "ended" ? "This auction just ended." : "Bidding isn’t available on this listing right now."}</p>
                        ) : null}
                        <div>
                          <Button type="submit" disabled={!bidCheck.ok || bidBusy}>
                            {bidBusy ? "Bidding…" : "Place bid"}
                          </Button>
                        </div>
                      </form>
                    ) : listing.status === "reserved" && isWinner && canPayNow ? (
                      <div className="flex flex-col items-start gap-2">
                        <p className="text-sm text-[#f3ecdf]">
                          You won this auction for {dual((currentBidCents ?? 0) / 100, "USD")} — pay now to complete the purchase.
                        </p>
                        {paymentMode === "unconfigured" ? (
                          <p className="text-sm text-[#f3ecdf]">
                            Card checkout opens when live payments launch. Message the seller if you need to arrange payment another way.
                          </p>
                        ) : (
                          <>
                            <Button type="button" disabled={checkoutBusy} onClick={() => void startCheckout()}>
                              {checkoutBusy ? "Starting checkout…" : "Pay now"}
                            </Button>
                            <p className="text-xs leading-relaxed text-[#b3a694]">
                              {paymentMode === "live"
                                ? "You’ll pay on Stripe’s secure checkout page. The order is recorded once payment confirms."
                                : "Test mode only: Stripe opens a test Checkout page and no real money moves."}
                            </p>
                          </>
                        )}
                        {checkoutError ? <p className="text-sm text-[#e8a0a0]">{checkoutError}</p> : null}
                      </div>
                    ) : (
                      <p className="text-sm text-[#b3a694]">
                        {listing.status === "reserved"
                          ? isWinner
                            ? "You won this auction — the seller will be in touch about payment."
                            : "This auction has ended."
                          : "This auction has ended."}
                      </p>
                    )}
                  </div>
                  <BidHistory bids={bids} startingBidCents={startingBidCents} />
                </>
              ) : (
                <>
                  {isDrop && drop ? (
                    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                      <h3 className="mb-3 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Live drop</h3>
                      {drop.status === "scheduled" ? (
                        <p className="text-sm leading-relaxed text-[#f3ecdf]">
                          This drop goes live {new Date(drop.startsAt).toLocaleString()} — {drop.stock} units at {dual((listing.priceCents ?? 0) / 100, "USD")}{" "}
                          each. Claims open when it goes live.
                        </p>
                      ) : drop.status === "sold-out" ? (
                        <p className="text-sm leading-relaxed text-[#f3ecdf]">This drop is sold out.</p>
                      ) : activeClaim ? (
                        <>
                          <p className="mb-2 text-sm leading-relaxed text-[#f3ecdf]">
                            You claimed one unit — pay before {new Date(activeClaim.expiresAt).toLocaleString()} or the hold releases.
                          </p>
                          {paymentMode === "unconfigured" ? (
                            <p className="mt-2 text-sm leading-relaxed text-[#f3ecdf]">
                              Card checkout isn’t live yet — it opens when live payments launch. Your claim holds the unit meanwhile; message the seller if you need to arrange payment.
                            </p>
                          ) : (
                            <>
                              <Button type="button" disabled={checkoutBusy} onClick={() => void payClaim()}>
                                {checkoutBusy ? "Starting checkout…" : "Pay now"}
                              </Button>
                              <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">
                                {paymentMode === "live"
                                  ? "You’ll pay on Stripe’s secure checkout page. The order is recorded once payment confirms."
                                  : "Test mode only: Stripe opens a test Checkout page and no real money moves. The order is recorded once payment confirms."}
                              </p>
                            </>
                          )}
                          {checkoutError ? <p className="mt-2 text-sm text-[#e8a0a0]">{checkoutError}</p> : null}
                        </>
                      ) : (
                        <>
                          <p className="mb-2 text-sm leading-relaxed text-[#f3ecdf]">
                            {drop.unitsLeft} of {drop.stock} left — one per buyer, first come first served. Your claim holds a unit for an hour.
                          </p>
                          <Button type="button" disabled={claimBusy || drop.unitsLeft <= 0} onClick={() => void claimOne()}>
                            <Gift className="size-4 shrink-0" aria-hidden />
                            {claimBusy ? "Claiming…" : "Claim one"}
                          </Button>
                          <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">Test mode only: Stripe opens a test Checkout page and no real money moves.</p>
                          {claimError ? <p className="mt-2 text-sm text-[#e8a0a0]">{claimError}</p> : null}
                          {claimMessage ? <p className="mt-2 text-sm text-[#f3ecdf]">{claimMessage}</p> : null}
                        </>
                      )}
                    </div>
                  ) : (
                  <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                    <h3 className="mb-3 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{canPayNow ? "Pay for this copy" : "Buy this copy"}</h3>
                    {giveaway ? (
                      <p className="mb-3 rounded-xl border border-[#d4a574]/40 bg-[#d4a574]/10 p-3 text-sm text-[#f3ecdf]">
                        Giveaway:{" "}
                        <Link href={`/giveaways/${giveaway.id}`} className="hover:underline">
                          {giveaway.title}
                        </Link>{" "}
                        <span className="text-[#b3a694]">
                          · {giveaway.entryCount} {giveaway.entryCount === 1 ? "entry" : "entries"} — one entry per person, winner picked at random.
                        </span>
                      </p>
                    ) : null}
                    {paymentMode === "unconfigured" ? (
                      <p className="text-sm leading-relaxed text-[#f3ecdf]">
                        {canPayNow
                          ? "This listing is reserved for you — card checkout opens when live payments launch. Message the seller below if you need to arrange payment another way."
                          : "Card checkout isn’t live yet — it opens when live payments launch. Make an offer or message the seller below to arrange this sale."}
                      </p>
                    ) : (
                      <Button type="button" disabled={(!forSale && !canPayNow) || checkoutBusy || (!isAuction && listing.priceCents === null)} onClick={() => void startCheckout()}>
                        <ShoppingBag className="size-4 shrink-0" aria-hidden />
                        {checkoutBusy
                          ? "Starting checkout…"
                          : canPayNow
                            ? "Pay now"
                            : paymentMode === "live"
                              ? "Buy"
                              : "Buy — test checkout"}
                      </Button>
                    )}
                    {!isAuction && forSale && listing.priceCents === null ? (
                      <p className="mt-2 text-sm text-[#b3a694]">No price yet — this is a Best Offer listing. Make an offer below and ask the seller.</p>
                    ) : null}
                    {forSale && !canPayNow && paymentMode !== "unconfigured" ? (
                      <label className="mt-3 flex max-w-xs flex-col gap-1 text-sm text-[#f3ecdf]">
                        Coupon code (optional)
                        <input
                          value={couponCode}
                          onChange={(event) => setCouponCode(event.target.value)}
                          placeholder="WELCOME10"
                          className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
                        />
                      </label>
                    ) : null}
                    {paymentMode === "unconfigured" ? null : (
                      <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">
                        {canPayNow
                          ? "This listing is reserved for you — pay now to complete the purchase. The order is recorded once payment confirms."
                          : paymentMode === "live"
                            ? "You’ll pay on Stripe’s secure checkout page. The order is recorded once payment confirms."
                            : "Test mode only: Stripe opens a test Checkout page and no real money moves. The order is recorded once payment confirms."}
                      </p>
                    )}
                    {checkoutError ? <p className="mt-2 text-sm text-[#e8a0a0]">{checkoutError}</p> : null}
                  </div>
                  )}
                  {viewerId && offers !== null && offers.length > 0 ? (
                    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your offers</h3>
                      <ul className="flex flex-col gap-3">
                        {offers.map((offer) => (
                          <OfferItem
                            key={offer.id}
                            offer={offer}
                            listingId={listing.id}
                            viewerIsSeller={false}
                            actionsEnabled={forSale}
                            deciding={decidingOffer}
                            onDecide={(entry, status) => void decideOffer(entry, status)}
                            onCounter={(entry, amountCents, message) => counterOfferFn(entry, amountCents, message)}
                          />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <form onSubmit={submitOffer} className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                    <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Make an offer</h3>
                    {isDrop ? <p className="text-sm text-[#b3a694]">Drops sell by claim — offers aren’t taken on a drop.</p> : null}
                    {isDraft && sellerUnclaimed ? (
                      <p className="text-sm text-[#b3a694]">
                        The seller hasn’t joined Charsi yet — your offer goes to them by Discord DM, and the listing stays a draft until they claim it.
                      </p>
                    ) : null}
                    <label className="flex items-center gap-2 text-sm">
                      <span className="text-[#b3a694]">$</span>
                      <input
                        value={offerAmount}
                        onChange={(event) => setOfferAmount(event.target.value)}
                        inputMode="decimal"
                        placeholder="10.00"
                        disabled={!canOffer || isDrop}
                        className="h-10 w-36 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
                      />
                    </label>
                    <textarea
                      value={offerMessage}
                      onChange={(event) => setOfferMessage(event.target.value)}
                      rows={2}
                      maxLength={1000}
                      disabled={!canOffer || isDrop}
                      placeholder="A short note for the seller (optional)."
                      className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
                    />
                    {offerError ? <p className="text-sm text-[#e8a0a0]">{offerError}</p> : null}
                    {offerSent ? (
                      <p className="text-sm text-[#f3ecdf]">
                        {offerSellerNotified
                          ? "Offer sent — the seller hasn't joined Charsi yet, so we've DM'd them on Discord to claim this listing."
                          : "Offer sent. The seller sees it on this listing."}
                      </p>
                    ) : null}
                    <div>
                      <Button type="submit" disabled={!canOffer || isDrop}>
                        <Send className="size-4 shrink-0" aria-hidden />
                        Send offer
                      </Button>
                    </div>
                  </form>
                </>
              )}

              <form onSubmit={submitInquiry} className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Contact seller</h3>
                <textarea
                  value={inquiryMessage}
                  onChange={(event) => setInquiryMessage(event.target.value)}
                  rows={2}
                  maxLength={1000}
                  disabled={!forSale}
                  placeholder="Ask about the card, shipping, or anything else."
                  className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
                />
                {inquiryError ? <p className="text-sm text-[#e8a0a0]">{inquiryError}</p> : null}
                {inquirySent ? (
                  <p className="text-sm text-[#f3ecdf]">
                    {inquirySent}
                    {myThreadId ? (
                      <>
                        {" "}
                        <Link href={`/messages/${myThreadId}`} className="text-[#ecd0ab] hover:underline">
                          View the thread
                        </Link>
                      </>
                    ) : null}
                  </p>
                ) : null}
                <div>
                  <Button type="submit" variant="outline" disabled={!forSale}>
                    <MessageCircle className="size-4 shrink-0" aria-hidden />
                    Send message
                  </Button>
                </div>
              </form>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
