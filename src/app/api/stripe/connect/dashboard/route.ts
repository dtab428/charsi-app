import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { createDashboardLink } from "@/lib/connect";

/** A one-time login link to the seller's Stripe Express dashboard. */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "stripe-connect");
  if ("response" in checked) return checked.response;
  try {
    const url = await createDashboardLink(checked.user.id);
    if (!url) return Response.json({ error: "Payouts aren’t set up yet — connect your bank first." }, { status: 409 });
    return Response.json({ url }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
