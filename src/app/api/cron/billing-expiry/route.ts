import { listExpiredCancellations, listExpiredPilots, setBillingStatus } from "@/lib/server-billing";
import { cronGuard, noStore } from "@/lib/market-guard";

/**
 * Vercel Cron: persist expired pilots (slice 12, spec §17.3) and expired
 * cancels (migration 039). Called daily with `Authorization: Bearer <CRON_SECRET>`.
 *
 * A server whose 30-day pilot ended without a subscription moves
 * pilot → past_due. A server whose cancel_at passed moves canceling →
 * cancelled, with the cancel flags cleared. The transitions themselves
 * go through the single funnel setBillingStatus (server-billing.ts) —
 * the `server.pilot_ended` event for slice 22. The effective status
 * already reads as past_due / cancelled before this runs
 * (server-billing.ts), so the cron is persistence, not the decision.
 * A missing migration 020 / 039 skips quietly (no pilots / cancels
 * found) instead of failing the run.
 *
 * Nothing here charges anyone or creates a Stripe subscription — the
 * subscription itself is created in the Stripe dashboard (test mode)
 * or a later slice's Checkout/portal flow, and the webhook records
 * the state. No live payments until the §17.4 dispute/chargeback
 * design is decided.
 */
export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  const expired = await listExpiredPilots();
  const transitioned: string[] = [];
  for (const guildId of expired) {
    if (await setBillingStatus(guildId, "past_due")) transitioned.push(guildId);
  }
  const expiredCancels = await listExpiredCancellations();
  const cancelled: string[] = [];
  for (const guildId of expiredCancels) {
    if (await setBillingStatus(guildId, "cancelled", { clearCancel: true })) cancelled.push(guildId);
  }
  return Response.json({ expired: transitioned.length, guildIds: transitioned, cancelled: cancelled.length, cancelledGuildIds: cancelled }, { headers: noStore });
}
