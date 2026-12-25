import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { getListing, listOfferEvents, listOffers } from "@/lib/marketplace-store";

type Params = Promise<{ id: string; offerId: string }>;

/** Every step of one offer's history — the original offer, each counter, the decision — oldest first. The seller and that offer's buyer only. */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id, offerId } = await params;
  const checked = await guardAuthed(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    const offers = await listOffers(id);
    const offer = offers.find((entry) => entry.id === offerId);
    if (!offer) return Response.json({ error: "No offer like that." }, { status: 404 });
    if (listing.sellerId !== checked.user.id && offer.buyerId !== checked.user.id) {
      return Response.json({ error: "Only the seller and that buyer see this offer's history." }, { status: 403 });
    }
    const events = await listOfferEvents(offerId);
    return Response.json({ offer, events }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
