import { isAuctionsNotSetupError, listBids, placeBid } from "@/lib/auction-store";
import { maskBidderName, nextMinimumBid } from "@/lib/auctions";
import { dbErrorResponse, guardRead, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { getListing } from "@/lib/marketplace-store";
import { buildOutbidEmail } from "@/lib/email";
import { emitNotification } from "@/lib/notifications";
import { appOrigin, currentUser } from "@/lib/session";

type Params = Promise<{ id: string }>;

/**
 * Bid history for an auction listing. Public: amounts are public, bidder
 * names are masked for everyone except the seller (who sees them all)
 * and the bidder themself. A signed-out viewer sees masked names only.
 * Until migration 008 is applied this answers 503 with setup
 * instructions instead of failing — the listing itself can't be read
 * then either (LISTING_COLS needs the auction columns).
 */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardRead(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.listingType !== "auction") return Response.json({ error: "That listing isn’t an auction." }, { status: 400 });
    const bids = await listBids(id);
    const viewer = await currentUser();
    const isSeller = viewer?.id === listing.sellerId;
    return Response.json(
      {
        bids: bids.map((bid) => ({
          id: bid.id,
          amountCents: bid.amountCents,
          createdAt: bid.createdAt,
          bidderName: isSeller || bid.bidderId === viewer?.id ? bid.bidderName : maskBidderName(bid.bidderName),
          mine: viewer !== null && bid.bidderId === viewer.id,
        })),
      },
      { headers: noStore },
    );
  } catch (error) {
    if (isAuctionsNotSetupError(error)) {
      return Response.json({ error: "Auctions aren’t set up yet — migration 008 hasn’t been applied.", unconfigured: true }, { status: 503 });
    }
    return dbErrorResponse(error);
  }
}

/**
 * Place a bid. Bids are binding, ascending, and time-bound — not offers:
 * the amount must be at least the current minimum (starting bid, then
 * current bid + the increment for its band), enforced by placeBid in one
 * row-locked transaction. A bid that lands after the end is rejected as
 * ended (410). The displaced bidder gets an outbid email, best-effort.
 */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const amountCents = asPriceCents(input.amountCents);
  if (amountCents === null) {
    return Response.json({ error: "Send a bid between $0.50 and $100,000." }, { status: 400 });
  }
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.listingType !== "auction") return Response.json({ error: "That listing isn’t an auction." }, { status: 400 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "You can’t bid on your own auction." }, { status: 400 });
    const result = await placeBid(id, { id: checked.user.id, name: checked.user.name }, amountCents);
    if (!result.ok) {
      switch (result.reason) {
        case "not-found":
          return Response.json({ error: "No listing like that." }, { status: 404 });
        case "not-auction":
          return Response.json({ error: "That listing isn’t an auction." }, { status: 400 });
        case "own-listing":
          return Response.json({ error: "You can’t bid on your own auction." }, { status: 400 });
        case "not-active":
        case "ended":
          return Response.json({ error: "This auction has ended." }, { status: 410 });
        case "below-minimum":
          return Response.json(
            { error: `That bid is too low — the minimum is $${((result.minimumCents ?? 0) / 100).toFixed(2)}.`, minimumCents: result.minimumCents },
            { status: 400 },
          );
      }
    }
    // Slice 22: the displaced bidder gets ONE outbid notification
    // (feed + DM + the same transactional email as before, with the
    // minimum bid in it) instead of the standalone notifyOutbid email,
    // and the seller hears about the bid too. Both best-effort — the
    // bid already landed.
    if (result.outbid) {
      const minimumCents = nextMinimumBid(result.listing.currentBidCents, result.listing.startingBidCents ?? 0);
      await emitNotification(
        {
          userId: result.outbid.bidderId,
          type: "outbid",
          title: `You've been outbid on ${listing.card?.name ?? listing.cardId}`,
          body: `Someone outbid you on ${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""} — the current bid is now $${(result.bid.amountCents / 100).toFixed(2)}, and the minimum bid is $${(minimumCents / 100).toFixed(2)}.`,
          link: `/listings/${id}`,
          refType: "bid",
          refId: result.bid.id,
          emailMode: "transactional",
          email: buildOutbidEmail({
            bidderName: result.outbid.bidderName,
            cardName: listing.card?.name ?? listing.cardId,
            printLabel: listing.printLabel,
            amountCents: result.bid.amountCents,
            minimumCents,
            url: `${appOrigin(request)}/listings/${id}`,
          }),
        },
        appOrigin(request),
      ).catch(() => undefined);
    }
    await emitNotification(
      {
        userId: listing.sellerId,
        type: "bid_received",
        title: `New bid on ${listing.card?.name ?? listing.cardId}`,
        body: `${checked.user.name} bid $${(result.bid.amountCents / 100).toFixed(2)}${listing.printLabel ? ` on ${listing.printLabel}` : ""}.`,
        link: `/listings/${id}`,
        refType: "bid",
        refId: result.bid.id,
      },
      appOrigin(request),
    ).catch(() => undefined);
    return Response.json(
      {
        bid: result.bid,
        listing: result.listing,
        minimumCents: nextMinimumBid(result.listing.currentBidCents, result.listing.startingBidCents ?? 0),
      },
      { status: 201, headers: noStore },
    );
  } catch (error) {
    if (isAuctionsNotSetupError(error)) {
      return Response.json({ error: "Auctions aren’t set up yet — migration 008 hasn’t been applied.", unconfigured: true }, { status: 503 });
    }
    return dbErrorResponse(error);
  }
}
