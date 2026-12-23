import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardRead, noStore } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { publicListingSummary } from "@/lib/public-listing";

type Params = Promise<{ id: string }>;

/**
 * Public listing summary — the endpoint the Buy button embed reads
 * (slice 16, spec §16.3). No key, no sign-in: a listing is public by
 * design, and this returns only the public summary (price, status,
 * seller name, checkout page). The embed renders from this and links
 * the buyer to the Charsi listing page, where the existing checkout
 * runs — no secrets ever reach the embed.
 */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardRead(request, "public-listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404, headers: noStore });
    return Response.json({ listing: publicListingSummary(listing) }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t load right now." }, { status: 503, headers: noStore });
  }
}
