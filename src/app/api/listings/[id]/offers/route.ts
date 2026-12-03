import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage, asPriceCents } from "@/lib/marketplace";
import { createOffer, getListing, listOffers } from "@/lib/marketplace-store";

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
  const amountCents = asPriceCents(input.amountCents);
  const message = asMessage(input.message ?? "");
  if (amountCents === null || message === null) {
    return Response.json({ error: "Send an amount between $0.50 and $100,000, and a note under 1,000 characters." }, { status: 400 });
  }
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    // Auctions take bids, not offers (design Q10).
    if (listing.listingType === "auction") return Response.json({ error: "That’s an auction — place a bid on the listing instead of an offer." }, { status: 400 });
    if (listing.status !== "active") return Response.json({ error: "That listing isn’t taking offers right now." }, { status: 409 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    const offer = await createOffer({
      listingId: id,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      amountCents,
      message,
    });
    return Response.json({ offer }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
