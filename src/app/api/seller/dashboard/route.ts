import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { listOrdersForUser } from "@/lib/order-store";
import { referralLinkForSeller } from "@/lib/referrals";
import { getSellerDashboard } from "@/lib/seller-analytics";
import { appOrigin } from "@/lib/session";

/**
 * The seller's own dashboard (slice 15, spec §16.3): revenue, orders,
 * products, customers, coupon + referral numbers, and their recent
 * sales. Seller-scoped by construction — the route only ever reads
 * the caller's own orders (§9 safety).
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "seller-dashboard");
  if ("response" in checked) return checked.response;
  try {
    const dashboard = await getSellerDashboard(checked.user.id);
    if (!dashboard) {
      return Response.json(
        { error: "Payments aren’t set up yet. Apply db/migrations/009_payments.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
        { status: 503 },
      );
    }
    const recent = (await listOrdersForUser(checked.user.id))
      .filter((order) => order.role === "sold")
      .slice(0, 10);
    return Response.json(
      {
        dashboard,
        referralLink: referralLinkForSeller(appOrigin(request), checked.user.id),
        recentSales: recent,
      },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
