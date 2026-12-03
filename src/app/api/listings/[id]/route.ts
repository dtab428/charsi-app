import { dbErrorResponse, guardRead, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { getListing, updateListing } from "@/lib/marketplace-store";

type Params = Promise<{ id: string }>;

export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardRead(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    return Response.json({ listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/** The seller reprices, re-activates, or cancels their own listing. Sold listings cannot be changed. */
export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const priceCents = input.priceCents === undefined ? undefined : asPriceCents(input.priceCents);
  const status =
    input.status === undefined ? undefined : input.status === "active" || input.status === "cancelled" ? input.status : null;
  if (priceCents === null || status === null || (priceCents === undefined && status === undefined)) {
    return Response.json({ error: "Nothing to change — send a price between $0.50 and $100,000, or a status of active or cancelled." }, { status: 400 });
  }
  try {
    const listing = await updateListing(id, checked.user.id, { priceCents, status });
    if (!listing) return Response.json({ error: "That listing isn’t yours, or it can’t be changed now." }, { status: 404 });
    return Response.json({ listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/** Cancelling is a soft delete: the listing stays in the database as cancelled. */
export async function DELETE(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await updateListing(id, checked.user.id, { status: "cancelled" });
    if (!listing) return Response.json({ error: "That listing isn’t yours, or it can’t be changed now." }, { status: 404 });
    return Response.json({ listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
