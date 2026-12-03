import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage } from "@/lib/marketplace";
import { createInquiry, getListing, listInquiries } from "@/lib/marketplace-store";

type Params = Promise<{ id: string }>;

export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.sellerId !== checked.user.id) {
      return Response.json({ error: "Only the seller sees inquiries on this listing." }, { status: 403 });
    }
    const inquiries = await listInquiries(id);
    return Response.json({ inquiries }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * Contact the seller. Charsi has no messaging yet, so the reply hands the
 * buyer the seller's Discord name — the conversation itself happens on
 * Discord for now. The inquiry is stored so the seller can see who asked.
 */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const message = asMessage(input.message);
  if (message === null) return Response.json({ error: "Write a message between 1 and 1,000 characters." }, { status: 400 });
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.status !== "active") return Response.json({ error: "That listing isn’t taking questions right now." }, { status: 409 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    const inquiry = await createInquiry({
      listingId: id,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      message,
    });
    return Response.json(
      { inquiry, sellerName: listing.sellerName, note: `Message saved. Reach ${listing.sellerName} on Discord to talk details.` },
      { status: 201, headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
