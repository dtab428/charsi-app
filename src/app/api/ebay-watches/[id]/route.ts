import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { defaultListingWatchStore } from "@/lib/ebay-listing-watch-store";

/**
 * Cancel one of the signed-in user's eBay listing watches. Only
 * the owner's own watch can be cancelled — a watch id that isn't
 * theirs (or isn't there) answers 404. The row stays as history;
 * the card watch it created is untouched.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await guardWrite(request, "ebay-watches");
  if ("response" in guard) return guard.response;
  const { id } = await params;
  try {
    const watches = await defaultListingWatchStore.listForUser(guard.user.id);
    const watch = watches.find((candidate) => candidate.id === id);
    if (!watch) return Response.json({ error: "That watch isn't on your list." }, { status: 404 });
    if (watch.status === "cancelled") return Response.json({ ok: true }, { headers: noStore });
    await defaultListingWatchStore.update(id, { status: "cancelled", closedAt: new Date().toISOString() });
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
