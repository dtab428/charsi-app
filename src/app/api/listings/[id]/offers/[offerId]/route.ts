import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { decideOffer, getListing, listOffers, withdrawOffer } from "@/lib/marketplace-store";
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
  if (status !== "accepted" && status !== "declined" && status !== "withdrawn") {
    return Response.json({ error: "An offer can be accepted, declined, or withdrawn." }, { status: 400 });
  }
  try {
    // Slice 22: decideOffer declines every other open offer when one
    // is accepted — those buyers need to hear it too. Read them
    // BEFORE deciding, or the list is empty afterwards.
    const listing = await getListing(id);
    const openBefore = status === "accepted" ? await listOffers(id).then((all) => all.filter((offer) => offer.status === "open" && offer.id !== offerId)) : [];
    const offer =
      status === "withdrawn"
        ? await withdrawOffer(id, offerId, checked.user.id)
        : await decideOffer(id, offerId, checked.user.id, status);
    if (!offer) return Response.json({ error: "That offer isn’t yours to change, or it’s already decided." }, { status: 404 });
    // Best-effort — the decision already landed.
    if (status !== "withdrawn" && listing) {
      const origin = appOrigin(request);
      const cardLabel = `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`;
      const amount = `$${(offer.amountCents / 100).toFixed(2)}`;
      const notify = (userId: string, type: "offer_accepted" | "offer_declined", title: string, body: string) =>
        emitNotification({ userId, type, title, body, link: `/listings/${id}`, refType: "offer", refId: offer.id }, origin).catch(() => undefined);
      if (status === "accepted") {
        await notify(
          offer.buyerId,
          "offer_accepted",
          `Your ${amount} offer was accepted`,
          `The seller accepted your ${amount} offer on ${cardLabel} — you can check out now.`,
        );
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
        await notify(
          offer.buyerId,
          "offer_declined",
          `Your ${amount} offer was declined`,
          `The seller declined your ${amount} offer on ${cardLabel}.`,
        );
      }
    }
    return Response.json({ offer }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
