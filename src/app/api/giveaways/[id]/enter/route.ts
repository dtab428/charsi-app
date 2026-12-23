import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { enterGiveaway } from "@/lib/giveaways";

/**
 * Enter a giveaway: one entry per person, open giveaways only. The
 * mechanism is plain — the giveaway page says it: one entry each, the
 * winner is picked at random from all entries when the seller draws.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const checked = await guardWrite(request, "giveaway-enter");
  if ("response" in checked) return checked.response;
  const { id } = await params;
  try {
    const result = await enterGiveaway(id, checked.user.id);
    if (result === "missing") return Response.json({ error: "No giveaway like that." }, { status: 404 });
    if (result === "closed") return Response.json({ error: "This giveaway isn’t taking entries anymore." }, { status: 409 });
    if (result === "already") return Response.json({ entered: true, note: "You’re already entered." }, { headers: noStore });
    return Response.json({ entered: true, note: "You’re in — one entry, picked at random when the seller draws." }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
