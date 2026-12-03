import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asFavoritePrintSlug, markSeen } from "@/lib/favorites-store";

/**
 * Mark favorites seen: { all: true } marks every favorite, or
 * { cardId, printSlug? } marks one. After this, listings created before
 * now no longer count as new for those favorites.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, "favorites-seen");
  if ("response" in guard) return guard.response;
  const body = await readBody(request);
  if (!body) return Response.json({ error: "Send { all: true } or a cardId." }, { status: 400, headers: noStore });
  try {
    if (body.all === true) {
      await markSeen(guard.user.id);
      return Response.json({ ok: true }, { headers: noStore });
    }
    const cardId = typeof body.cardId === "string" ? body.cardId.trim() : "";
    if (!cardId || cardId.length > 100) return Response.json({ error: "Send a cardId." }, { status: 400, headers: noStore });
    await markSeen(guard.user.id, cardId, asFavoritePrintSlug(body.printSlug));
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
