import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asListingFavoriteId, listListingFavorites, setListingFavorite } from "@/lib/listing-favorites-store";
import { getListing } from "@/lib/marketplace-store";

/**
 * Charsi listing favorites (Dec 26, 2026 — wishlist category 3):
 * one exact listing on Charsi, favorited with a heart. GET lists
 * the signed-in user's favorites with the listing snapshot the
 * Watching view renders; POST toggles one favorite, idempotently.
 * Signed-in only — favorites are account-bound. A signed-out GET
 * answers 401 (the Watching view treats that as "sign in to see
 * favorites"); a signed-out POST answers 401 the same way.
 * A favorite is refused for a draft (not public yet) and for the
 * viewer's own listing (you track other people's listings, not
 * your own — yours live in My Listings).
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "listing-favorites");
  if ("response" in checked) return checked.response;
  try {
    const favorites = await listListingFavorites(checked.user.id);
    return Response.json({ favorites }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "listing-favorites");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const listingId = asListingFavoriteId(input?.listingId);
  const favorited = input?.favorited === true;
  if (!listingId) return Response.json({ error: "No listing like that." }, { status: 400 });
  try {
    const listing = await getListing(listingId);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.status === "draft") return Response.json({ error: "That listing isn't public yet." }, { status: 400 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "You can't favorite your own listing." }, { status: 400 });
    const next = await setListingFavorite(checked.user.id, listingId, favorited);
    return Response.json({ favorited: next }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
