import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { decideOffer, withdrawOffer } from "@/lib/marketplace-store";

type Params = Promise<{ id: string; offerId: string }>;

export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id, offerId } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const status = input.status;
  if (status !== "accepted" && status !== "declined" && status !== "withdrawn") {
    return Response.json({ error: "An offer can be accepted, declined, or withdrawn." }, { status: 400 });
  }
  try {
    const offer =
      status === "withdrawn"
        ? await withdrawOffer(id, offerId, checked.user.id)
        : await decideOffer(id, offerId, checked.user.id, status);
    if (!offer) return Response.json({ error: "That offer isn’t yours to change, or it’s already decided." }, { status: 404 });
    return Response.json({ offer }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
