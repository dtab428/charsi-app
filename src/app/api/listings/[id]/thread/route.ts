import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getOrCreateConversation, listConversationsForUser } from "@/lib/conversations-store";
import { getListing } from "@/lib/marketplace-store";

type Params = Promise<{ id: string }>;

/**
 * The thread for one listing. POST is the seller's "Reply" — it
 * creates (or finds) the thread with a buyer and returns it, so the
 * seller lands in /messages/{id}. GET is the buyer's own thread for
 * this listing, so the listing page can link straight into it.
 */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const buyerId = typeof input.buyerId === "string" ? input.buyerId.trim() : "";
  if (!buyerId) return Response.json({ error: "Say who you’re replying to." }, { status: 400 });
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.sellerId !== checked.user.id) return Response.json({ error: "Only the seller starts a thread from a listing." }, { status: 403 });
    if (buyerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    const conversation = await getOrCreateConversation(id, buyerId, checked.user.id);
    return Response.json({ conversation }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    const threads = await listConversationsForUser(checked.user.id);
    const conversation = threads.find((thread) => thread.listingId === id) ?? null;
    return Response.json({ conversation }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
