import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, noStore } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { publicListingSummary } from "@/lib/public-listing";
import { authenticatePublicApi, requireApiScope } from "@/lib/public-api";

type Params = Promise<{ id: string }>;

/**
 * Public API — read one listing (slice 16, spec §16.3).
 * GET /api/v1/listings/:id — Authorization: Bearer <api-key>.
 * The public summary only: price, status, seller name, and the Charsi
 * page that runs the checkout. Enough to render a Buy button or drive
 * a buy — never payout or private seller data.
 */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await authenticatePublicApi(request);
  if ("response" in checked) return checked.response;
  const scope = requireApiScope(checked.auth, "listings:read");
  if (scope) return scope;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404, headers: noStore });
    return Response.json({ listing: publicListingSummary(listing) }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t load right now." }, { status: 503, headers: noStore });
  }
}
