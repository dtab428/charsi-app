"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CardPicture } from "@/components/card-picture";
import { findPrinting } from "@/lib/printing";
import { finishOf, money, releaseYear } from "@/lib/format";
import { dollarsToCents, type InquiryRow, type OfferRow, type PublicListing } from "@/lib/marketplace";
import { printingName } from "@/lib/printing";
import { WEAR_LABEL, isWear } from "@/lib/wear";
import type { PriceQuote } from "@/lib/types";

export function ListingDetail({ listing, viewerId }: { listing: PublicListing; viewerId: string | null }) {
  const router = useRouter();
  const isMine = viewerId === listing.sellerId;
  const card = listing.card;
  const finish = finishOf(listing.printSlug);
  const condition =
    listing.kind === "graded" && listing.company && listing.grade
      ? `${listing.company} ${listing.grade}`
      : isWear(listing.wear)
        ? WEAR_LABEL[listing.wear]
        : "Raw";

  const [market, setMarket] = useState<number | null | undefined>(undefined);
  const [offers, setOffers] = useState<OfferRow[] | null>(null);
  const [inquiries, setInquiries] = useState<InquiryRow[] | null>(null);
  const [offerAmount, setOfferAmount] = useState("");
  const [offerMessage, setOfferMessage] = useState("");
  const [offerError, setOfferError] = useState<string | null>(null);
  const [offerSent, setOfferSent] = useState(false);
  const [inquiryMessage, setInquiryMessage] = useState("");
  const [inquiryError, setInquiryError] = useState<string | null>(null);
  const [inquirySent, setInquirySent] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [reprice, setReprice] = useState("");
  const [repriceError, setRepriceError] = useState<string | null>(null);
  const [banner] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search).get("checkout");
    if (query === "test-success")
      return "Test checkout completed in test mode. No real money moved and no order was recorded — checkout webhooks arrive in slice 3.";
    if (query === "cancelled") return "Test checkout was cancelled. The listing is still for sale.";
    return null;
  });

  useEffect(() => {
    let live = true;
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
  }, [listing.cardId, listing.printSlug]);

  async function loadSellerData() {
    const [offersResponse, inquiriesResponse] = await Promise.all([
      fetch(`/api/listings/${listing.id}/offers`),
      fetch(`/api/listings/${listing.id}/inquiries`),
    ]);
    if (offersResponse.ok) setOffers(((await offersResponse.json()) as { offers?: OfferRow[] }).offers ?? []);
    if (inquiriesResponse.ok) setInquiries(((await inquiriesResponse.json()) as { inquiries?: InquiryRow[] }).inquiries ?? []);
  }

  useEffect(() => {
    if (!isMine) return;
    let live = true;
    fetch(`/api/listings/${listing.id}/offers`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { offers?: OfferRow[] } | null) => {
        if (live) setOffers(payload?.offers ?? []);
      })
      .catch(() => {
        if (live) setOffers([]);
      });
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
  }, [isMine, listing.id]);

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
    const payload = (await response.json()) as { error?: string };
    if (!response.ok) {
      setOfferError(payload.error ?? "That didn’t send.");
      return;
    }
    setOfferError(null);
    setOfferSent(true);
    setOfferAmount("");
    setOfferMessage("");
    toast("Offer sent.");
  }

  async function submitInquiry(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch(`/api/listings/${listing.id}/inquiries`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: inquiryMessage }),
    });
    const payload = (await response.json()) as { error?: string; note?: string };
    if (!response.ok) {
      setInquiryError(payload.error ?? "That didn’t send.");
      return;
    }
    setInquiryError(null);
    setInquirySent(payload.note ?? "Message saved.");
    setInquiryMessage("");
  }

  async function startCheckout() {
    setCheckoutBusy(true);
    setCheckoutError(null);
    const response = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ listingId: listing.id }),
    });
    const payload = (await response.json()) as { error?: string; url?: string };
    if (!response.ok || !payload.url) {
      setCheckoutError(payload.error ?? "Test checkout couldn’t start.");
      setCheckoutBusy(false);
      return;
    }
    window.location.href = payload.url;
  }

  async function decideOffer(offer: OfferRow, status: "accepted" | "declined") {
    const response = await fetch(`/api/listings/${listing.id}/offers/${offer.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!response.ok) {
      toast.error("That didn’t save.");
      return;
    }
    toast(status === "accepted" ? "Offer accepted — the listing is reserved for this buyer." : "Offer declined.");
    await loadSellerData();
    router.refresh();
  }

  async function savePrice(event: React.FormEvent) {
    event.preventDefault();
    const priceCents = dollarsToCents(reprice);
    if (priceCents === null) {
      setRepriceError("Enter a price between $0.50 and $100,000.");
      return;
    }
    const response = await fetch(`/api/listings/${listing.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ priceCents }),
    });
    if (!response.ok) {
      setRepriceError("That didn’t save.");
      return;
    }
    toast("Price updated.");
    router.refresh();
  }

  async function cancelListing() {
    const response = await fetch(`/api/listings/${listing.id}`, { method: "DELETE" });
    if (!response.ok) {
      toast.error("That didn’t cancel.");
      return;
    }
    toast("Listing cancelled.");
    router.push("/listings");
  }

  const forSale = listing.status === "active";

  return (
    <div className="flex flex-col gap-5">
      {banner ? <p className="rounded-2xl border border-[#f0d7a4]/50 bg-[#2a2216] p-4 text-sm leading-relaxed text-[#f3ecdf]">{banner}</p> : null}
      {listing.status !== "active" ? (
        <p className="rounded-2xl border border-dashed border-white/15 p-4 text-sm text-[#b3a694]">
          This listing is {listing.status}. {listing.status === "reserved" ? "A buyer’s offer was accepted and the sale is being arranged." : ""}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
        <aside className="flex flex-col gap-4">
          {card ? (
            <CardPicture src={card.large} alt={card.name} finish={finish} width={480} height={670} priority className="rounded-xl bg-[#2a241e]" />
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
            </dl>
          ) : null}
        </aside>

        <div className="flex min-w-0 flex-col gap-5">
          <div>
            <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">{card?.name ?? listing.cardId}</h1>
            <p className="mt-2 text-sm text-[#b3a694]">
              {[card?.setName, card ? releaseYear(card.releaseDate) : "", listing.printLabel].filter(Boolean).join(" · ")}
              {card ? (
                <>
                  {" · "}
                  <Link href={`/card/${card.id}/${listing.printSlug}`} className="text-[#ecd0ab] hover:underline">
                    Card page
                  </Link>
                </>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-baseline gap-4">
            <p className="font-serif text-4xl text-[#f3ecdf]">{money(listing.priceCents / 100, "USD")}</p>
            {market !== undefined ? (
              <p className="text-sm text-[#b3a694]">{market != null ? `Market ${money(market, "USD")} for this printing` : "No market price for this printing yet."}</p>
            ) : null}
          </div>
          {listing.notes ? <p className="text-sm leading-relaxed text-[#f3ecdf]">{listing.notes}</p> : null}
          <p className="text-sm text-[#b3a694]">
            Sold by {listing.sellerName}
            {listing.quantity > 1 ? ` · ${listing.quantity} copies` : " · 1 copy"}
          </p>

          {!viewerId ? (
            <div className="rounded-2xl border border-dashed border-white/15 p-4 text-sm text-[#b3a694]">
              Sign in with Discord to make an offer, contact the seller, or check out.
            </div>
          ) : isMine ? (
            <section className="flex flex-col gap-5">
              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your listing</h3>
                <form onSubmit={savePrice} className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-[#b3a694]">Price $</span>
                  <input
                    value={reprice}
                    onChange={(event) => setReprice(event.target.value)}
                    inputMode="decimal"
                    placeholder={(listing.priceCents / 100).toFixed(2)}
                    className="h-9 w-32 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
                  />
                  <Button type="submit" size="sm">
                    Update price
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={cancelListing}>
                    Cancel listing
                  </Button>
                </form>
                {repriceError ? <p className="mt-2 text-sm text-[#e8a0a0]">{repriceError}</p> : null}
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Offers</h3>
                {offers === null ? (
                  <p className="text-sm text-[#b3a694]">Loading…</p>
                ) : offers.length === 0 ? (
                  <p className="text-sm text-[#b3a694]">No offers yet.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {offers.map((offer) => (
                      <li key={offer.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>
                          <span className="font-serif text-lg text-[#f3ecdf]">{money(offer.amountCents / 100, "USD")}</span>{" "}
                          <span className="text-[#b3a694]">
                            from {offer.buyerName} · {offer.status}
                          </span>
                          {offer.message ? <span className="block text-xs text-[#b3a694]">“{offer.message}”</span> : null}
                        </span>
                        {offer.status === "open" && forSale ? (
                          <span className="flex gap-2">
                            <Button type="button" size="sm" onClick={() => void decideOffer(offer, "accepted")}>
                              Accept
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => void decideOffer(offer, "declined")}>
                              Decline
                            </Button>
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Messages from buyers</h3>
                {inquiries === null ? (
                  <p className="text-sm text-[#b3a694]">Loading…</p>
                ) : inquiries.length === 0 ? (
                  <p className="text-sm text-[#b3a694]">No messages yet. Buyers reach you on Discord — your name is on the listing.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {inquiries.map((inquiry) => (
                      <li key={inquiry.id} className="text-sm">
                        <span className="text-[#b3a694]">{inquiry.buyerName}:</span> <span className="text-[#f3ecdf]">{inquiry.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          ) : (
            <section className="flex flex-col gap-5">
              <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-3 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Buy this copy</h3>
                <Button type="button" disabled={!forSale || checkoutBusy} onClick={() => void startCheckout()}>
                  {checkoutBusy ? "Starting test checkout…" : "Buy — test checkout"}
                </Button>
                <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">
                  Test mode only: Stripe opens a test Checkout page and no real money moves. No order is recorded yet — that arrives with checkout webhooks
                  in slice 3.
                </p>
                {checkoutError ? <p className="mt-2 text-sm text-[#e8a0a0]">{checkoutError}</p> : null}
              </div>

              <form onSubmit={submitOffer} className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Make an offer</h3>
                <label className="flex items-center gap-2 text-sm">
                  <span className="text-[#b3a694]">$</span>
                  <input
                    value={offerAmount}
                    onChange={(event) => setOfferAmount(event.target.value)}
                    inputMode="decimal"
                    placeholder="10.00"
                    disabled={!forSale}
                    className="h-10 w-36 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
                  />
                </label>
                <textarea
                  value={offerMessage}
                  onChange={(event) => setOfferMessage(event.target.value)}
                  rows={2}
                  maxLength={1000}
                  disabled={!forSale}
                  placeholder="A short note for the seller (optional)."
                  className="resize-y rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4] disabled:opacity-50"
                />
                {offerError ? <p className="text-sm text-[#e8a0a0]">{offerError}</p> : null}
                {offerSent ? <p className="text-sm text-[#f3ecdf]">Offer sent. The seller sees it on this listing.</p> : null}
                <div>
                  <Button type="submit" disabled={!forSale}>
                    Send offer
                  </Button>
                </div>
              </form>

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
                {inquirySent ? <p className="text-sm text-[#f3ecdf]">{inquirySent}</p> : null}
                <div>
                  <Button type="submit" variant="outline" disabled={!forSale}>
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
