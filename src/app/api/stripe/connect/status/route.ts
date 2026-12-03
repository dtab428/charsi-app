import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { getBankLast4, refreshConnectAccount } from "@/lib/connect";

/**
 * The seller's payout status: onboarding state, whether Stripe has
 * charges and payouts enabled, and the bank last-4 when there is one.
 * Refreshes the flags from Stripe on demand — Stripe is the source of
 * truth, the database row is a cache. No keys or full bank details are
 * ever returned.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "stripe-connect");
  if ("response" in checked) return checked.response;
  try {
    const account = await refreshConnectAccount(checked.user.id);
    if (!account) return Response.json({ status: "not_started", chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false, bankLast4: null }, { headers: noStore });
    const bankLast4 = account.onboardingStatus === "ready" ? await getBankLast4(checked.user.id) : null;
    return Response.json(
      { status: account.onboardingStatus, chargesEnabled: account.chargesEnabled, payoutsEnabled: account.payoutsEnabled, detailsSubmitted: account.detailsSubmitted, bankLast4 },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
