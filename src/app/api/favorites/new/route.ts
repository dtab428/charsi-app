import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { getNewCounts } from "@/lib/favorites-store";

/** How many new listings each of the signed-in user's favorites has, since they last viewed the wishlist. */
export async function GET(request: Request) {
  const guard = await guardAuthed(request, "favorites-new");
  if ("response" in guard) return guard.response;
  try {
    const counts = await getNewCounts(guard.user.id);
    return Response.json({ counts }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
