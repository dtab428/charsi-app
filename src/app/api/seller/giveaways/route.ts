import { dbErrorResponse, guardAuthed, noStore, readBody } from "@/lib/market-guard";
import { createGiveaway, listGiveawaysForSeller, validateGiveawayInput } from "@/lib/giveaways";
import { getListing } from "@/lib/marketplace-store";

/**
 * The seller's giveaways (slice 15, spec §16.3). GET lists the
 * caller's own giveaways; POST creates one for one of their listings.
 * POST body: { listingId, title, endsAt? }. The prize listing must be
 * the caller's own — checked here and again in createGiveaway.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "seller-giveaways");
  if ("response" in checked) return checked.response;
  try {
    return Response.json({ giveaways: await listGiveawaysForSeller(checked.user.id) }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardAuthed(request, "seller-giveaways");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const listingId = typeof input?.listingId === "string" ? input.listingId : "";
  const endsAt = typeof input?.endsAt === "string" && input.endsAt.trim() ? input.endsAt : null;
  try {
    const listing = await getListing(listingId);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.sellerId !== checked.user.id) return Response.json({ error: "That listing isn’t yours." }, { status: 403 });
    // A blank title defaults to the prize card.
    const rawTitle = typeof input?.title === "string" ? input.title.trim() : "";
    const title = rawTitle || `Win this ${listing.card?.name ?? "card"} — ${listing.printLabel}`;
    const validation = validateGiveawayInput({ listingId, title, endsAt });
    if (validation) return Response.json({ error: validation }, { status: 400 });
    const created = await createGiveaway(checked.user.id, { listingId, title, endsAt });
    if (!created) {
      return Response.json(
        { error: "Giveaways aren’t set up yet. Apply db/migrations/023_slice15_seller_analytics.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
        { status: 503 },
      );
    }
    return Response.json({ giveaway: created }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
