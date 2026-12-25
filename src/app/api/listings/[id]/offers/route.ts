import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage, asPriceCents } from "@/lib/marketplace";
import { createOffer, getListing, listOffers } from "@/lib/marketplace-store";
import { emitNotification } from "@/lib/notifications";
import {
  buildSellerSignupLink,
  isRegisteredSeller,
  isUnclaimedDiscordDraft,
  notifySellerOfInterest,
  pendingTransactionPath,
} from "@/lib/seller-loop";
import { appOrigin } from "@/lib/session";

type Params = Promise<{ id: string }>;

export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    const all = await listOffers(id);
    const open = all.filter((offer) => offer.status === "open");
    // The seller sees every offer; a buyer sees only their own, plus the count.
    const visible = listing.sellerId === checked.user.id ? all : all.filter((offer) => offer.buyerId === checked.user.id);
    return Response.json({ offers: visible, openCount: open.length }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/** Make an offer on an active listing. The seller is not told your max — only the amount you send. */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  // The amount and the note are checked separately so the error can
  // name the actual problem (Dec 25: a $5 offer with the optional
  // note left empty was rejected and the error blamed the amount).
  const amountCents = asPriceCents(input.amountCents);
  if (amountCents === null) {
    return Response.json({ error: "Enter an amount between $0.50 and $100,000, like 12.50." }, { status: 400 });
  }
  const message = asMessage(input.message ?? "");
  if (message === null) {
    return Response.json({ error: "Keep the note under 1,000 characters." }, { status: 400 });
  }
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    // Auctions take bids, not offers (design Q10).
    if (listing.listingType === "auction") return Response.json({ error: "That’s an auction — place a bid on the listing instead of an offer." }, { status: 400 });
    // Slice 17: an offer on an unclaimed Discord draft IS the
    // zero-friction loop's trigger. Drafts are otherwise author-only,
    // but a draft from a Discord post mirrors a public post, and the
    // buyer showing interest is what brings its seller onto Charsi.
    // The listing stays a draft — no auto-publish, no sale — and the
    // seller must publish before they can accept (decideOffer needs
    // an active listing). A draft from a registered seller, or any
    // other non-active listing, still takes no offers.
    let sellerUnregistered = false;
    if (listing.status !== "active") {
      if (!isUnclaimedDiscordDraft(listing)) return Response.json({ error: "That listing isn’t taking offers right now." }, { status: 409 });
      sellerUnregistered = (await isRegisteredSeller(listing.sellerId)) === false;
      if (!sellerUnregistered) return Response.json({ error: "That listing isn’t taking offers right now." }, { status: 409 });
    } else {
      sellerUnregistered = (await isRegisteredSeller(listing.sellerId)) === false;
    }
    if (listing.sellerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    const offer = await createOffer({
      listingId: id,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      amountCents,
      message,
    });
    // Slice 17: the seller is unregistered, so the bot DMs them with
    // the offer and a one-click sign-up link landing on this listing.
    // Best-effort — the offer is already recorded, and the seller
    // still sees it when they sign in.
    let sellerNotified = false;
    let delivery: { bell: boolean; discordDm: boolean; email: boolean; notSetup: boolean; degraded: boolean; dmError: string | null } | null = null;
    if (sellerUnregistered) {
      const origin = appOrigin(request);
      const result = await notifySellerOfInterest({
        listingId: listing.id,
        sellerId: listing.sellerId,
        cardLabel: `${listing.card?.name ?? listing.cardId} · ${listing.printLabel}`,
        priceCents: amountCents,
        kind: "offer",
        refId: offer.id,
        buyerId: checked.user.id,
        buyerName: checked.user.name,
        buyerMessage: message,
        listingUrl: `${origin}/listings/${listing.id}`,
        signupUrl: buildSellerSignupLink(origin, pendingTransactionPath(listing.id, { kind: "offer", offerId: offer.id })),
      });
      sellerNotified = result.sent;
    } else {
      // Slice 22: a registered seller gets the offer in their feed
      // (bell) and on their enabled channels — the Dec 22 gap, where
      // an offer notified the seller NOWHERE, is closed here. The
      // unregistered path above stays the only notification for an
      // unregistered seller — no double-notify, and no feed row for
      // a user with no account.
      const cardLabel = `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`;
      const emitted = await emitNotification(
        {
          userId: listing.sellerId,
          type: "offer_received",
          title: `New offer on ${cardLabel}`,
          body: `${checked.user.name} offered $${(amountCents / 100).toFixed(2)}${message ? ` — “${message}”` : ""}.`,
          link: `/listings/${listing.id}`,
          refType: "offer",
          refId: offer.id,
        },
        appOrigin(request),
      ).catch(() => ({ created: false, notSetup: false, degraded: false, dmError: undefined as string | undefined, delivered: { discordDm: false, email: false } }));
      sellerNotified = emitted.created && (emitted.delivered.discordDm || emitted.delivered.email);
      delivery = {
        bell: emitted.created,
        discordDm: emitted.created && emitted.delivered.discordDm,
        email: emitted.created && emitted.delivered.email,
        notSetup: emitted.notSetup === true,
        degraded: emitted.degraded === true,
        dmError: emitted.dmError ?? null,
      };
    }
    return Response.json({ offer, sellerNotified, delivery }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
