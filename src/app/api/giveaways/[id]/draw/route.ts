import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { drawGiveaway } from "@/lib/giveaways";

/**
 * Draw a giveaway's winner. Only the seller who created it can draw,
 * only once, only while it is open — drawGiveaway enforces all three
 * in one transaction and picks uniformly at random. The winner is
 * recorded on the giveaway and is final.
 *
 * §25 seam: this is the `giveaway.won` event's single creation point;
 * slice 22 wires the notification feed in here.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const checked = await guardWrite(request, "giveaway-draw");
  if ("response" in checked) return checked.response;
  const { id } = await params;
  try {
    const winnerId = await drawGiveaway(id, checked.user.id);
    if (!winnerId) {
      return Response.json({ error: "Nothing to draw — the giveaway is already drawn, has no entries, or isn’t yours." }, { status: 409 });
    }
    return Response.json({ winnerId }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
