import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage, asPriceCents } from "@/lib/marketplace";
import { counterOffer, decideOffer, getListing, listOffers, withdrawOffer } from "@/lib/marketplace-store";
import { emitNotification } from "@/lib/notifications";
import { appOrigin } from "@/lib/session";

type Params = Promise<{ id: string; offerId: string }>;

export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id, offerId } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const status = input.status;
  if (status !== "accepted" && status !== "declined" && status !== "withdrawn" && status !== "countered") {
    return Response.json({ error: "An offer can be accepted, declined, withdrawn, or countered." }, { status: 400 });
  }
  // A counter carries a new amount (and an optional note), checked up
  // front so the error can name the problem.
  const counterAmountCents = status === "countered" ? asPriceCents(input.amountCents) : null;
  if (status === "countered" && counterAmountCents === null) {
    return Response.json({ error: "Enter a counter amount between $0.50 and $100,000, like 12.50." }, { status: 400 });
  }
  const counterMessage = status === "countered" ? asMessage(input.message ?? "") : null;
  if (status === "countered" && counterMessage === null) {
    return Response.json({ error: "Keep the note under 1,000 characters." }, { status: 400 });
  }
  try {
    // Slice 22: decideOffer declines every other open offer when one
    // is accepted — those buyers need to hear it too. Read them
    // BEFORE deciding, or the list is empty afterwards.
    const listing = await getListing(id);
    const openBefore = status === "accepted" ? await listOffers(id).then((all) => all.filter((offer) => offer.status === "open" && offer.id !== offerId)) : [];
    if (status === "countered" && counterAmountCents !== null && counterMessage !== null) {
      const result = await counterOffer(id, offerId, checked.user.id, counterAmountCents, counterMessage);
      if (!result) return Response.json({ error: "That offer isn’t yours to counter, or it’s already decided." }, { status: 404 });
      const { offer, event } = result;
      // The counter goes to the other side: the seller countering
      // notifies the buyer, and the buyer countering back notifies
      // the seller. The notification dedupes on the counter EVENT
      // row, never the offer — back-and-forth counters never dedupe
      // each other away.
      let counterNotified = false;
      if (listing) {
        const origin = appOrigin(request);
        const cardLabel = `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`;
        const amount = `$${(counterAmountCents / 100).toFixed(2)}`;
        const otherId = event.actorRole === "seller" ? offer.buyerId : listing.sellerId;
        const actorName = event.actorRole === "seller" ? listing.sellerName : offer.buyerName;
        const emitted = await emitNotification(
          {
            userId: otherId,
            type: "offer_countered",
            title: `${actorName} countered at ${amount}`,
            body: `${actorName} countered your offer on ${cardLabel} at ${amount}${counterMessage ? ` — “${counterMessage}”` : ""}.`,
            link: `/listings/${id}`,
            refType: "offer_event",
            refId: event.id,
          },
          origin,
        ).catch(() => ({ created: false, notSetup: false, degraded: false, dmError: undefined as string | undefined, delivered: { discordDm: false, email: false } }));
        counterNotified = emitted.created && (emitted.delivered.discordDm || emitted.delivered.email);
      }
      return Response.json({ offer, event, counterNotified }, { headers: noStore });
    }
    const offer =
      status === "withdrawn"
        ? await withdrawOffer(id, offerId, checked.user.id)
        : status === "accepted" || status === "declined"
          ? await decideOffer(id, offerId, checked.user.id, status)
          : null;
    if (!offer) return Response.json({ error: "That offer isn’t yours to change, or it’s already decided." }, { status: 404 });
    // Best-effort — the decision already landed.
    if (status !== "withdrawn" && listing) {
      const origin = appOrigin(request);
      const cardLabel = `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`;
      const amount = `$${(offer.amountCents / 100).toFixed(2)}`;
      const notify = (userId: string, type: "offer_accepted" | "offer_declined", title: string, body: string) =>
        emitNotification({ userId, type, title, body, link: `/listings/${id}`, refType: "offer", refId: offer.id }, origin).catch(() => undefined);
      if (status === "accepted") {
        if (checked.user.id === listing.sellerId) {
          await notify(
            offer.buyerId,
            "offer_accepted",
            `Your ${amount} offer was accepted`,
            `The seller accepted your ${amount} offer on ${cardLabel} — you can check out now.`,
          );
        } else {
          // The buyer accepted the seller's counter — the seller is
          // the one who needs to hear it (the listing is reserved
          // for this buyer now).
          await notify(
            listing.sellerId,
            "offer_accepted",
            `${offer.buyerName} accepted your ${amount} counter`,
            `${offer.buyerName} accepted your ${amount} counter on ${cardLabel} — the listing is reserved for them.`,
          );
        }
        for (const other of openBefore) {
          await emitNotification(
            {
              userId: other.buyerId,
              type: "offer_declined",
              title: `Your ${amount} offer on ${cardLabel} was declined`,
              body: `Another offer was accepted on ${cardLabel}. Your offer of $${(other.amountCents / 100).toFixed(2)} was declined.`,
              link: `/listings/${id}`,
              refType: "offer",
              refId: other.id,
            },
            origin,
          ).catch(() => undefined);
        }
      } else {
        if (checked.user.id === listing.sellerId) {
          await notify(
            offer.buyerId,
            "offer_declined",
            `Your ${amount} offer was declined`,
            `The seller declined your ${amount} offer on ${cardLabel}.`,
          );
        } else {
          await notify(
            listing.sellerId,
            "offer_declined",
            `${offer.buyerName} declined your ${amount} counter`,
            `${offer.buyerName} declined your ${amount} counter on ${cardLabel}.`,
          );
        }
      }
    }
    return Response.json({ offer }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
