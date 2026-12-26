import { dbErrorResponse, guardAuthed, guardWrite, noStore } from "@/lib/market-guard";
import { createListingWatch, listingWatchReplyText } from "@/lib/ebay-listing-watch";
import { defaultListingWatchStore } from "@/lib/ebay-listing-watch-store";

/**
 * eBay listing watches (the Watching home's listing half).
 *
 * GET lists the signed-in user's watches, active first, closed
 * ones kept as history. POST creates one — the same clean,
 * authenticated endpoint a future Chrome extension calls with the
 * eBay item id (the extension sits on the listing page with a
 * "Watch on Charsi" button): POST { itemId } with the site's
 * session cookie, and the response carries the watch plus
 * `already` when it (or the card wishlist entry) already existed,
 * so the extension shows "already watching/wishlisted" instead of
 * double-adding. A link works the same way: POST { link }.
 * A pull failure answers 502 with the specific reason — the caller
 * shows it and offers a retry, never a bare spinner.
 */
export async function GET(request: Request) {
  const guard = await guardAuthed(request, "ebay-watches");
  if ("response" in guard) return guard.response;
  try {
    const watches = await defaultListingWatchStore.listForUser(guard.user.id);
    return Response.json({ watches }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const guard = await guardWrite(request, "ebay-watches");
  if ("response" in guard) return guard.response;
  const body = (await request.json().catch(() => null)) as {
    link?: unknown;
    itemId?: unknown;
    maxBidCents?: unknown;
  } | null;
  const link = typeof body?.link === "string" ? body.link.trim() : "";
  const itemId = typeof body?.itemId === "string" ? body.itemId.trim() : "";
  const maxBidCents =
    body?.maxBidCents == null ? null : Number.isInteger(body.maxBidCents) && (body.maxBidCents as number) >= 0 ? (body.maxBidCents as number) : NaN;
  if (!link && !itemId) {
    return Response.json({ error: "Give me the eBay listing link or item id." }, { status: 400 });
  }
  if (Number.isNaN(maxBidCents)) {
    return Response.json({ error: "Max bid has to be a whole number of cents, or left blank." }, { status: 400 });
  }
  try {
    const result = await createListingWatch(
      guard.user.id,
      { link: link || undefined, itemId: itemId || undefined, maxBidCents },
      { store: defaultListingWatchStore },
    );
    if (!result.ok) return Response.json({ error: result.error }, { status: 502 });
    return Response.json(
      {
        ok: true,
        already: "already" in result ? result.already : false,
        notAuction: "notAuction" in result,
        watch: "watch" in result ? result.watch : null,
        listing: result.listing,
        cardWatch: result.cardWatch,
        note: result.note,
        reply: listingWatchReplyText(result, maxBidCents),
      },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
