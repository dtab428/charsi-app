import { dbErrorResponse, guardRead, noStore } from "@/lib/market-guard";
import { getGiveaway } from "@/lib/giveaways";

/** One giveaway, public read — title, prize listing, status, winner. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const checked = await guardRead(request, "giveaways");
  if ("response" in checked) return checked.response;
  const { id } = await params;
  try {
    const giveaway = await getGiveaway(id);
    if (!giveaway) return Response.json({ error: "No giveaway like that." }, { status: 404 });
    return Response.json({ giveaway }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
