import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { parseSocialUrl } from "@/lib/social-accounts";
import { listFindsForHandle, listUnclaimedFinds, storeSocialFind } from "@/lib/social-finds";

export const dynamic = "force-dynamic";

/**
 * Social finds (spec §36.5): GET ?handle= lists unclaimed finds for a
 * handle (the claim search); GET with no handle lists recent unclaimed
 * finds. POST is the link-fed intake — paste a post URL from X,
 * Instagram, Reddit, Facebook or eBay and it becomes an unclaimed
 * find, never a listing. Optional cardId + priceCents when the poster
 * already knows the card; otherwise the find waits for a collector
 * match or a claimer to pick the card on draft review.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "social-finds");
  if ("response" in checked) return checked.response;
  const url = new URL(request.url);
  const handle = url.searchParams.get("handle");
  const source = url.searchParams.get("source");
  try {
    if (handle && source && ["reddit", "instagram", "x", "facebook", "ebay", "discord"].includes(source)) {
      const finds = await listFindsForHandle(source as Parameters<typeof listFindsForHandle>[0], handle);
      return Response.json({ finds }, { headers: noStore });
    }
    // No source given: search the public queue and filter by handle.
    // The queue is small in Phase 1; a cross-source index comes later.
    const finds = await listUnclaimedFinds(50);
    const filtered = handle ? finds.filter((find) => find.authorHandle.toLowerCase() === handle.toLowerCase()) : finds;
    return Response.json({ finds: filtered }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "social-finds");
  if ("response" in checked) return checked.response;
  const body = await readBody(request);
  if (!body || typeof body.url !== "string") {
    return Response.json({ error: "Send { url } — a post link from X, Instagram, Reddit, Facebook or eBay." }, { status: 400, headers: noStore });
  }
  const parsed = parseSocialUrl(body.url);
  if (!parsed) {
    return Response.json(
      { error: "That link isn't a post on X, Instagram, Reddit, Facebook or eBay. Paste the link to the post itself, not a profile." },
      { status: 400, headers: noStore },
    );
  }
  const priceCents =
    typeof body.priceCents === "number" && Number.isInteger(body.priceCents) && body.priceCents > 0 ? body.priceCents : null;
  const cardId = typeof body.cardId === "string" && body.cardId.length > 0 ? body.cardId : null;
  // The author handle is often unknown on a pasted link — "" stores as
  // "unknown seller" and skips auto-match; the claim still works, it
  // just waits on Dan instead of drafting at once.
  const authorHandle = typeof body.authorHandle === "string" ? body.authorHandle.trim() : "";
  try {
    const { find, isNew } = await storeSocialFind({
      source: parsed.provider,
      sourcePostId: parsed.postId,
      sourceUrl: body.url,
      authorHandle,
      title: typeof body.title === "string" ? body.title : `Found on ${parsed.provider}`,
      priceCents,
      cardId,
    });
    return Response.json({ find, isNew }, { status: isNew ? 201 : 200, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
